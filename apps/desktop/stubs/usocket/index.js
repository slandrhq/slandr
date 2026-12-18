// The packaged app leaves usocket out (scripts/package.mjs): its native part was never built there, and its node-gyp 7
// chain (tar 6, request, uuid 3) only carried advisories. dbus-next catches this the way it caught usocket's missing
// native module before, and connects through Node's own sockets.
throw new Error('usocket is left out of the Slandr desktop app')
