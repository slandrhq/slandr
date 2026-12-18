/*
 * slandr-video (0.10.0, S104): the video service's one program. It runs ffmpeg and ffprobe for the server, in a
 * container of its own: its own user (uid and gid 990, slandr-video), no network, no secrets, none of Linux's
 * capabilities, and only the work volume the server shares with it (/video). The server's lib/video.ts writes each run
 * as a job file into its own folder there; this claims it, runs the tool with the limits the server used to set itself
 * (memory, CPU time, open files, output size, no core files), at a lower priority, killed at its wall clock or when the
 * server cancels it, and writes what it printed and how it ended beside the job for the server to read.
 *
 * The work volume, as the server lays it out (lib/video.ts):
 *   /video                     the server's (uid 1000), group slandr-video, mode 2750: this can look, never change it
 *   /video/proc-<id>           one server process's folder, 2750 the same
 *   /video/proc-<id>/jobs      its jobs, 2770: this writes its answers here
 *     <job>.job                the server's: a run asked for (each field ended by a NUL: a header, the tool, its time in
 *                              ms, the most it may print, the largest file it may write, the count of arguments, the
 *                              arguments)
 *     <job>.run                the same file once claimed here (renamed, so it's claimed once)
 *     <job>.out                what the tool printed (stdout), at most the most it may print
 *     <job>.done               how it ended: "exit <code> <killed> <bytes>" or "signal <number> <killed> <bytes>" or
 *                              "error <word> 0 0", a line, then what it said on stderr (4,000 bytes at most)
 *     <job>.cancel             the server's: stop it now
 *   /video/proc-<id>/<random>  one video's folder, the server's, opened to this (2770) once the original is in it
 *
 * Arguments are handed to the tool as they are (execve, never a shell), with PATH alone in its environment. Its own
 * settings: VIDEO_DIR (/video), FFMPEG_PATH and FFPROBE_PATH (the image's), VIDEO_MEMORY_MB (1536, each run's address
 * space). `slandr-video health` is the container's health check.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define MAX_RUNNING 16
#define MAX_ARGS 512
#define MAX_JOB (256 * 1024)
#define ERR_KEEP 4000
#define MAX_MS (15LL * 60 * 1000)
#define MAX_OUT (128LL << 20)
#define MAX_FILE (4LL << 30)

struct job {
  int used;
  char jobs[PATH_MAX]; /* the jobs folder it came from */
  char id[96];
  pid_t pid;
  int out_fd, pipe_out, pipe_err;
  long long out_bytes, max_out;
  char err[ERR_KEEP + 1];
  int err_len;
  long long deadline, exited_at;
  int killed, exited, status;
};

static struct job jobs[MAX_RUNNING];
static const char *root = "/video", *ffmpeg = "/usr/local/bin/ffmpeg", *ffprobe = "/usr/local/bin/ffprobe";
static long long memory = 1536LL << 20;
static volatile sig_atomic_t stopping = 0;
/* Folder changes (a job renamed in, a cancel, a new process's folder) seen at once; a scan every half second besides */
static int ifd = -1;

static void say(const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  fputs("slandr-video: ", stderr);
  vfprintf(stderr, fmt, ap);
  fputc('\n', stderr);
  va_end(ap);
}

static long long now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

/* A job's name: what lib/video.ts makes (hex), nothing that could climb out of its folder */
static int good_id(const char *s, size_t n) {
  if (n == 0 || n >= sizeof(((struct job *)0)->id)) return 0;
  for (size_t i = 0; i < n; i++)
    if (!((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f'))) return 0;
  return 1;
}

static int path_of(char *buf, const char *dir, const char *id, const char *ext) {
  int n = snprintf(buf, PATH_MAX, "%s/%s%s", dir, id, ext);
  return n > 0 && n < PATH_MAX;
}

/* Writes <id>.done (by a temporary name, then renamed, so the server never reads half of one) */
static void answer(const char *dir, const char *id, const char *line, const char *err, int err_len) {
  char tmp[PATH_MAX], done[PATH_MAX];
  if (!path_of(tmp, dir, id, ".done-tmp") || !path_of(done, dir, id, ".done")) return;
  unlink(tmp);
  int fd = open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0640);
  if (fd < 0) { say("can't answer job %s in %s: %s", id, dir, strerror(errno)); return; }
  size_t n = strlen(line);
  int ok = write(fd, line, n) == (ssize_t)n && write(fd, "\n", 1) == 1 && (err_len <= 0 || write(fd, err, err_len) == err_len);
  close(fd);
  if (!ok || rename(tmp, done) != 0) { say("can't answer job %s in %s: %s", id, dir, strerror(errno)); unlink(tmp); }
}

static void fail_job(const char *dir, const char *id, const char *word) {
  char line[64];
  snprintf(line, sizeof line, "error %s 0 0", word);
  answer(dir, id, line, NULL, 0);
  char run[PATH_MAX];
  if (path_of(run, dir, id, ".run")) unlink(run);
}

static long long field(const char **p, const char *end, int *ok) {
  const char *s = *p;
  const char *z = memchr(s, '\0', end - s);
  if (!z || z == s) { *ok = 0; return 0; }
  char *e;
  errno = 0;
  long long v = strtoll(s, &e, 10);
  if (errno || e != z || v < 0) *ok = 0;
  *p = z + 1;
  return v;
}

static void start(const char *dir, const char *id) {
  char job[PATH_MAX], run[PATH_MAX], out[PATH_MAX];
  if (!path_of(job, dir, id, ".job") || !path_of(run, dir, id, ".run") || !path_of(out, dir, id, ".out")) return;
  /* Claimed once: whoever renames it has it */
  if (rename(job, run) != 0) return;
  int fd = open(run, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  struct stat st;
  if (fd < 0 || fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0 || st.st_size > MAX_JOB) {
    if (fd >= 0) close(fd);
    fail_job(dir, id, "bad-job");
    return;
  }
  char *body = malloc(st.st_size + 1);
  ssize_t got = body ? read(fd, body, st.st_size) : -1;
  close(fd);
  if (got != st.st_size) { free(body); fail_job(dir, id, "bad-job"); return; }
  body[got] = '\0';
  const char *p = body, *end = body + got;
  int ok = 1;
  const char *hz = memchr(p, '\0', end - p);
  if (!hz || strcmp(p, "slandr-video-job 1") != 0) ok = 0;
  const char *tool = NULL;
  long long ms = 0, max_out = 0, max_file = 0, argc = 0;
  if (ok) {
    p = hz + 1;
    const char *tz = memchr(p, '\0', end - p);
    if (!tz) ok = 0;
    else {
      if (strcmp(p, "ffmpeg") == 0) tool = ffmpeg;
      else if (strcmp(p, "ffprobe") == 0) tool = ffprobe;
      else ok = 0;
      p = tz + 1;
    }
  }
  if (ok) ms = field(&p, end, &ok);
  if (ok) max_out = field(&p, end, &ok);
  if (ok) max_file = field(&p, end, &ok);
  if (ok) argc = field(&p, end, &ok);
  if (ok && (ms <= 0 || argc > MAX_ARGS)) ok = 0;
  char *argv[MAX_ARGS + 2];
  if (ok) {
    argv[0] = (char *)(tool == ffmpeg ? "ffmpeg" : "ffprobe");
    for (long long i = 0; i < argc; i++) {
      const char *z = memchr(p, '\0', end - p);
      if (!z) { ok = 0; break; }
      argv[i + 1] = (char *)p;
      p = z + 1;
    }
    argv[argc + 1] = NULL;
    if (ok && p != end) ok = 0; /* nothing after the last argument */
  }
  if (!ok) { free(body); fail_job(dir, id, "bad-job"); return; }
  if (ms > MAX_MS) ms = MAX_MS;
  if (max_out <= 0 || max_out > MAX_OUT) max_out = max_out <= 0 ? (1LL << 20) : MAX_OUT;
  if (max_file > MAX_FILE) max_file = MAX_FILE;

  struct job *j = NULL;
  for (int i = 0; i < MAX_RUNNING; i++) if (!jobs[i].used) { j = &jobs[i]; break; }
  if (!j) { free(body); rename(run, job); return; } /* (never: the caller checks there's room) */
  int po[2], pe[2];
  int of = open(out, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0640);
  if (of < 0 || pipe2(po, O_CLOEXEC) != 0) { if (of >= 0) close(of); free(body); fail_job(dir, id, "no-room"); return; }
  if (pipe2(pe, O_CLOEXEC) != 0) { close(of); close(po[0]); close(po[1]); free(body); fail_job(dir, id, "no-room"); return; }
  long long cpu = (ms + 999) / 1000 * 2;
  pid_t pid = fork();
  if (pid == 0) {
    setpgid(0, 0);
    sigset_t none;
    sigemptyset(&none);
    sigprocmask(SIG_SETMASK, &none, NULL);
    signal(SIGTERM, SIG_DFL);
    signal(SIGINT, SIG_DFL);
    signal(SIGPIPE, SIG_DFL);
    int nul = open("/dev/null", O_RDONLY);
    if (nul >= 0) dup2(nul, 0); else close(0);
    dup2(po[1], 1);
    dup2(pe[1], 2);
    struct rlimit r;
    r.rlim_cur = r.rlim_max = (rlim_t)memory; setrlimit(RLIMIT_AS, &r);
    r.rlim_cur = r.rlim_max = (rlim_t)cpu; setrlimit(RLIMIT_CPU, &r);
    r.rlim_cur = r.rlim_max = 64; setrlimit(RLIMIT_NOFILE, &r);
    r.rlim_cur = r.rlim_max = 0; setrlimit(RLIMIT_CORE, &r);
    if (max_file > 0) { r.rlim_cur = r.rlim_max = (rlim_t)max_file; setrlimit(RLIMIT_FSIZE, &r); }
    setpriority(PRIO_PROCESS, 0, 10);
    umask(027);
    /* Every other descriptor is close-on-exec (this program opens nothing else without it) */
    char *env[] = { "PATH=/usr/local/bin:/usr/bin:/bin", NULL };
    execve(tool, argv, env);
    dprintf(2, "%s: can't run: %s\n", tool, strerror(errno));
    _exit(127);
  }
  close(po[1]);
  close(pe[1]);
  free(body);
  if (pid < 0) { close(of); close(po[0]); close(pe[0]); fail_job(dir, id, "no-room"); return; }
  setpgid(pid, pid);
  memset(j, 0, sizeof *j);
  j->used = 1;
  snprintf(j->jobs, sizeof j->jobs, "%s", dir);
  snprintf(j->id, sizeof j->id, "%s", id);
  j->pid = pid;
  j->out_fd = of;
  j->pipe_out = po[0];
  j->pipe_err = pe[0];
  j->max_out = max_out;
  j->deadline = now_ms() + ms;
}

/*
 * Anything left running that isn't a run of ours (0.10.0 F6 fix): a tool that started a session of its own escapes its
 * run's process-group kill, and as this user it could read or spoil every video prepared after it. Orphans come to the
 * runner (PID 1 here): every process whose parent is the runner and isn't a run is killed, each time round (at most
 * half a second). Docker's own (a health check, `docker exec`) have parent 0 and are left alone.
 */
static int is_run(pid_t pid);
static void sweep(void) {
  DIR *d = opendir("/proc");
  if (!d) return;
  struct dirent *e;
  pid_t self = getpid();
  while ((e = readdir(d))) {
    char *end;
    long pid = strtol(e->d_name, &end, 10);
    if (*end || pid <= 1 || pid == self) continue;
    char at[64], buf[512];
    snprintf(at, sizeof at, "/proc/%ld/stat", pid);
    int fd = open(at, O_RDONLY | O_CLOEXEC);
    if (fd < 0) continue;
    ssize_t n = read(fd, buf, sizeof buf - 1);
    close(fd);
    if (n <= 0) continue;
    buf[n] = '\0';
    /* pid (comm) state ppid …: the name may hold spaces and parentheses, so from the last ')' */
    char *rp = strrchr(buf, ')');
    if (!rp) continue;
    char state;
    long ppid;
    if (sscanf(rp + 1, " %c %ld", &state, &ppid) != 2) continue;
    if (ppid == self && !is_run((pid_t)pid)) { say("killed a process no run owns (%ld)", pid); kill((pid_t)pid, SIGKILL); }
  }
  closedir(d);
}

/*
 * What the tools made in the server's folders (a folder of this user's in a video's folder or the jobs folder) is
 * emptied here, as this user, without following a link (FTW_PHYS), when no run is going: the server never goes into a
 * folder that isn't its own, and removes the empty one.
 */
static int tidy_one(const char *path, const struct stat *st, int flag, struct FTW *f) {
  (void)st;
  if (f->level == 0) return 0;
  if (flag == FTW_DP) rmdir(path); else unlink(path);
  return 0;
}
static void tidy_in(const char *dir) {
  DIR *d = opendir(dir);
  if (!d) return;
  struct dirent *e;
  while ((e = readdir(d))) {
    if (e->d_name[0] == '.' && (!e->d_name[1] || (e->d_name[1] == '.' && !e->d_name[2]))) continue;
    char at[PATH_MAX];
    if (snprintf(at, sizeof at, "%s/%s", dir, e->d_name) >= (int)sizeof at) continue;
    struct stat st;
    if (lstat(at, &st) != 0 || !S_ISDIR(st.st_mode)) continue;
    if (st.st_uid == getuid()) { nftw(at, tidy_one, 16, FTW_PHYS | FTW_DEPTH | FTW_MOUNT); rmdir(at); }
  }
  closedir(d);
}
static void tidy(void) {
  DIR *r = opendir(root);
  if (!r) return;
  struct dirent *e;
  while ((e = readdir(r))) {
    if (strncmp(e->d_name, "proc-", 5) != 0) continue;
    char proc[PATH_MAX];
    if (snprintf(proc, sizeof proc, "%s/%s", root, e->d_name) >= (int)sizeof proc) continue;
    struct stat st;
    if (lstat(proc, &st) != 0 || !S_ISDIR(st.st_mode)) continue;
    DIR *p = opendir(proc);
    if (!p) continue;
    struct dirent *v;
    while ((v = readdir(p))) {
      if (v->d_name[0] == '.') continue;
      char at[PATH_MAX];
      if (snprintf(at, sizeof at, "%s/%s", proc, v->d_name) >= (int)sizeof at) continue;
      if (lstat(at, &st) == 0 && S_ISDIR(st.st_mode)) tidy_in(at);
    }
    closedir(p);
  }
  closedir(r);
}

static int running(void) {
  int n = 0;
  for (int i = 0; i < MAX_RUNNING; i++) n += jobs[i].used;
  return n;
}

static int is_run(pid_t pid) {
  for (int i = 0; i < MAX_RUNNING; i++) if (jobs[i].used && jobs[i].pid == pid && !jobs[i].exited) return 1;
  return 0;
}

static void stop_job(struct job *j) {
  if (!j->killed) { j->killed = 1; kill(-j->pid, SIGKILL); kill(j->pid, SIGKILL); }
}

static void finish(struct job *j) {
  char line[128];
  int st = j->status;
  /* Anything it left in its group goes with it */
  kill(-j->pid, SIGKILL);
  if (WIFEXITED(st)) snprintf(line, sizeof line, "exit %d %d %lld", WEXITSTATUS(st), j->killed, j->out_bytes);
  else snprintf(line, sizeof line, "signal %d %d %lld", WIFSIGNALED(st) ? WTERMSIG(st) : 0, j->killed, j->out_bytes);
  if (j->out_fd >= 0) close(j->out_fd);
  if (j->pipe_out >= 0) close(j->pipe_out);
  if (j->pipe_err >= 0) close(j->pipe_err);
  answer(j->jobs, j->id, line, j->err, j->err_len);
  char run[PATH_MAX];
  if (path_of(run, j->jobs, j->id, ".run")) unlink(run);
  j->used = 0;
}

/* Each server process's jobs folder: new jobs started while there's room, cancels and lost runs looked at */
static void scan(int first) {
  DIR *r = opendir(root);
  if (!r) return;
  if (ifd >= 0) inotify_add_watch(ifd, root, IN_CREATE | IN_ONLYDIR);
  struct dirent *e;
  while ((e = readdir(r))) {
    if (strncmp(e->d_name, "proc-", 5) != 0 || strchr(e->d_name, '/')) continue;
    char dir[PATH_MAX];
    if (snprintf(dir, sizeof dir, "%s/%s/jobs", root, e->d_name) >= (int)sizeof dir) continue;
    DIR *d = opendir(dir);
    if (!d) continue;
    /* (the same folder's watch again is the one it has) */
    if (ifd >= 0) inotify_add_watch(ifd, dir, IN_MOVED_TO | IN_CREATE);
    struct dirent *f;
    while ((f = readdir(d))) {
      const char *n = f->d_name;
      size_t len = strlen(n);
      if (len > 4 && strcmp(n + len - 4, ".job") == 0 && good_id(n, len - 4)) {
        if (running() >= MAX_RUNNING) continue;
        char id[96];
        memcpy(id, n, len - 4);
        id[len - 4] = '\0';
        start(dir, id);
      } else if (first && len > 4 && strcmp(n + len - 4, ".run") == 0 && good_id(n, len - 4)) {
        /* Claimed by this service before it stopped: it's not running now, said so at once */
        char id[96];
        memcpy(id, n, len - 4);
        id[len - 4] = '\0';
        fail_job(dir, id, "lost");
      }
    }
    closedir(d);
  }
  closedir(r);
  for (int i = 0; i < MAX_RUNNING; i++) {
    if (!jobs[i].used || jobs[i].exited) continue;
    char c[PATH_MAX];
    if (path_of(c, jobs[i].jobs, jobs[i].id, ".cancel") && access(c, F_OK) == 0) stop_job(&jobs[i]);
  }
}

static void on_stop(int sig) { (void)sig; stopping = 1; }

static void drain(struct job *j, int *fd, int is_out) {
  char buf[65536];
  ssize_t n = read(*fd, buf, sizeof buf);
  if (n <= 0) {
    if (n == 0 || (errno != EINTR && errno != EAGAIN)) { close(*fd); *fd = -1; }
    return;
  }
  if (is_out) {
    if (j->killed) return;
    if (j->out_bytes + n > j->max_out) { stop_job(j); return; }
    if (write(j->out_fd, buf, n) != n) { stop_job(j); return; }
    j->out_bytes += n;
  } else {
    int room = ERR_KEEP - j->err_len;
    if (room > 0) { int k = n < room ? (int)n : room; memcpy(j->err + j->err_len, buf, k); j->err_len += k; }
  }
}

static int health(void) {
  /* The runner is the container's first process, and the work volume is there to look in */
  if (kill(1, 0) != 0 && errno != EPERM) return 1;
  return access(root, R_OK | X_OK) == 0 ? 0 : 1;
}

int main(int argc, char **argv) {
  const char *v;
  if ((v = getenv("VIDEO_DIR")) && *v) root = v;
  if ((v = getenv("FFMPEG_PATH")) && *v) ffmpeg = v;
  if ((v = getenv("FFPROBE_PATH")) && *v) ffprobe = v;
  if ((v = getenv("VIDEO_MEMORY_MB")) && atoll(v) > 0) memory = atoll(v) << 20;
  if (argc > 1 && strcmp(argv[1], "health") == 0) return health();
  if (argc > 1) { fprintf(stderr, "usage: slandr-video [health]\n"); return 2; }
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on_stop;
  sigaction(SIGTERM, &sa, NULL);
  sigaction(SIGINT, &sa, NULL);
  signal(SIGPIPE, SIG_IGN);
  setvbuf(stderr, NULL, _IOLBF, 0);
  say("running ffmpeg and ffprobe for the server from %s, as uid %d gid %d", root, (int)getuid(), (int)getgid());
  if (access(root, R_OK | X_OK) != 0) say("can't look in %s yet: %s", root, strerror(errno));
  ifd = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
  if (ifd < 0) say("no inotify (%s): looking for jobs every 50 ms", strerror(errno));
  int first = 1;
  long long next_scan = 0, last_tidy = 0;
  while (!stopping) {
    long long t = now_ms();
    if (t >= next_scan) {
      scan(first); first = 0; next_scan = t + (ifd >= 0 ? 500 : 50);
      sweep();
      /* Idle: what the tools left in the server's folders goes (a second at most after the last run) */
      if (!running() && t - last_tidy > 1000) { tidy(); last_tidy = t; }
    }
    struct pollfd fds[MAX_RUNNING * 2 + 1];
    struct job *who[MAX_RUNNING * 2 + 1];
    int kinds[MAX_RUNNING * 2 + 1];
    int n = 0;
    if (ifd >= 0) { fds[n] = (struct pollfd){ ifd, POLLIN, 0 }; who[n] = NULL; kinds[n++] = 2; }
    long long wait = next_scan - now_ms();
    for (int i = 0; i < MAX_RUNNING; i++) {
      struct job *j = &jobs[i];
      if (!j->used) continue;
      if (!j->exited && now_ms() >= j->deadline) stop_job(j);
      if (j->pipe_out >= 0) { fds[n] = (struct pollfd){ j->pipe_out, POLLIN, 0 }; who[n] = j; kinds[n++] = 1; }
      if (j->pipe_err >= 0) { fds[n] = (struct pollfd){ j->pipe_err, POLLIN, 0 }; who[n] = j; kinds[n++] = 0; }
      if (!j->exited && j->deadline - now_ms() < wait) wait = j->deadline - now_ms();
    }
    if (wait < 0) wait = 0;
    int ready = poll(fds, n, (int)wait);
    if (ready > 0)
      for (int k = 0; k < n; k++) {
        if (!fds[k].revents) continue;
        if (kinds[k] == 2) {
          /* What changed doesn't matter: the scan reads the folders */
          char ev[4096] __attribute__((aligned(__alignof__(struct inotify_event))));
          while (read(ifd, ev, sizeof ev) > 0) {}
          next_scan = 0;
        } else drain(who[k], kinds[k] ? &who[k]->pipe_out : &who[k]->pipe_err, kinds[k]);
      }
    int st;
    pid_t pid;
    while ((pid = waitpid(-1, &st, WNOHANG)) > 0)
      for (int i = 0; i < MAX_RUNNING; i++)
        if (jobs[i].used && jobs[i].pid == pid) { jobs[i].exited = 1; jobs[i].status = st; jobs[i].exited_at = now_ms(); }
    for (int i = 0; i < MAX_RUNNING; i++) {
      struct job *j = &jobs[i];
      /* Done once it has ended and its output is read to the end (or a second after, if something it left holds it open) */
      if (j->used && j->exited && ((j->pipe_out < 0 && j->pipe_err < 0) || now_ms() - j->exited_at > 1000)) finish(j);
    }
  }
  for (int i = 0; i < MAX_RUNNING; i++) if (jobs[i].used) stop_job(&jobs[i]);
  say("stopping");
  return 0;
}
