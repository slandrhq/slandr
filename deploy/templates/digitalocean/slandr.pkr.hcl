# Slandr's DigitalOcean 1-Click image (0.9.18): Ubuntu 24.04 with Docker, Slandr's files in /opt/slandr and its images
# loaded, the firewall on, and a first-boot script (files/var/lib/cloud/scripts/per-instance/001_onboot) that sets up
# each Droplet with its own secrets on <its ip>.sslip.io. Built, not published: see README.md beside this.
#
#   deploy/templates/digitalocean/prepare.sh                         what it's made from, into out/
#   export DIGITALOCEAN_TOKEN=…                                      read from a file; never on a command line
#   packer init deploy/templates/digitalocean
#   packer build deploy/templates/digitalocean
#
# The token needs droplet create/read/delete, image (snapshot) create/read/delete and regions/sizes read. Packer
# uploads a throwaway SSH key to the account for the build (POST /v2/account/keys, which needs the ssh_key create
# scope) unless it's given a key already there (ssh_key_id) together with a private key it can log in with
# (ssh_private_key_file). That private key needn't be the account key's: ssh_public_key puts its public half on the
# build Droplet through cloud-init (90-cleanup.sh removes it again).

packer {
  required_plugins {
    digitalocean = {
      version = ">= 1.4.1"
      source  = "github.com/digitalocean/digitalocean"
    }
  }
}

variable "api_token" {
  type        = string
  default     = env("DIGITALOCEAN_TOKEN")
  sensitive   = true
  description = "DigitalOcean's API token: DIGITALOCEAN_TOKEN in the environment."
}

variable "region" {
  type    = string
  default = "sfo3"
}

# The smallest disk (25 GB): a snapshot can only go on Droplets with at least its builder's disk, so building on the
# smallest lets every size use it. Slandr itself wants 2 GB of memory or more (the Marketplace listing's minimum).
variable "size" {
  type    = string
  default = "s-1vcpu-1gb"
}

variable "base_image" {
  type    = string
  default = "ubuntu-24-04-x64"
}

# prepare.sh's output folder: slandr-source.tar.gz, slandr-images.tar.gz and manifest.txt
variable "inputs" {
  type    = string
  default = "out"
}

# archive: load the images prepare.sh saved (images that aren't published); pull: download the published ones
variable "slandr_images" {
  type    = string
  default = "archive"
  validation {
    condition     = contains(["archive", "pull"], var.slandr_images)
    error_message = "The slandr_images variable is archive or pull."
  }
}

# archive: prepare.sh's copy of the files, without git (a commit of your own); clone: the public repository at the
# release's tag, so the Droplet updates from it
variable "slandr_source" {
  type    = string
  default = "archive"
  validation {
    condition     = contains(["archive", "clone"], var.slandr_source)
    error_message = "The slandr_source variable is archive or clone."
  }
}

variable "snapshot_name" {
  type    = string
  default = ""
}

variable "tags" {
  type    = list(string)
  default = ["slandr-image-build"]
}

# A key already on the account and your own key for the build (see the top): all three, or none
variable "ssh_key_id" {
  type    = number
  default = 0
}

variable "ssh_public_key" {
  type    = string
  default = ""
}

variable "ssh_private_key_file" {
  type    = string
  default = ""
}

locals {
  inputs = substr(var.inputs, 0, 1) == "/" ? var.inputs : abspath("${path.root}/${var.inputs}")
  # prepare.sh's version; "unprepared" before it has run (packer validate works without out/)
  manifest      = "${local.inputs}/manifest.txt"
  version       = fileexists(local.manifest) ? regex("version=([0-9.]+)", file(local.manifest))[0] : "unprepared"
  snapshot_name = var.snapshot_name != "" ? var.snapshot_name : "slandr-${local.version}-${formatdate("YYYYMMDD-hhmm", timestamp())}"
  own_key       = var.ssh_key_id != 0 && var.ssh_public_key != "" && var.ssh_private_key_file != ""
  user_data     = local.own_key ? "#cloud-config\nssh_authorized_keys:\n  - ${var.ssh_public_key}\n" : null
}

source "digitalocean" "slandr" {
  api_token            = var.api_token
  image                = var.base_image
  region               = var.region
  size                 = var.size
  droplet_name         = "slandr-image-build"
  snapshot_name        = local.snapshot_name
  snapshot_regions     = [var.region]
  tags                 = var.tags
  ssh_username         = "root"
  user_data            = local.user_data
  ssh_key_id           = local.own_key ? var.ssh_key_id : null
  ssh_private_key_file = local.own_key ? var.ssh_private_key_file : null
  ssh_timeout          = "10m"
  # DigitalOcean's agent (/opt/digitalocean) fails its own image check: a Marketplace image goes without it
  droplet_agent = false
  monitoring    = false
}

build {
  sources = ["source.digitalocean.slandr"]

  provisioner "shell" {
    inline = ["mkdir -p /root/slandr-inputs"]
  }

  provisioner "file" {
    sources = concat(["${local.inputs}/manifest.txt"],
      var.slandr_source == "archive" ? ["${local.inputs}/slandr-source.tar.gz"] : [],
    var.slandr_images == "archive" ? ["${local.inputs}/slandr-images.tar.gz"] : [])
    destination = "/root/slandr-inputs/"
  }

  # The login message and the first-boot script, uploaded beside the rest: build.sh puts them where DigitalOcean's
  # 1-Click images have them only once cloud-init has finished on this build Droplet, which would otherwise run the
  # first-boot script here
  provisioner "file" {
    sources     = ["${path.root}/files/etc/update-motd.d/99-one-click", "${path.root}/files/var/lib/cloud/scripts/per-instance/001_onboot"]
    destination = "/root/slandr-inputs/"
  }

  provisioner "shell" {
    environment_vars = ["SLANDR_IMAGES=${var.slandr_images}", "SLANDR_SOURCE=${var.slandr_source}"]
    script           = "${path.root}/scripts/build.sh"
  }

  # DigitalOcean's Marketplace scripts: its cleanup (no keys, history, logs or cloud-init state left behind), then its
  # image check, which fails the build when the image wouldn't pass review
  provisioner "shell" {
    scripts = ["${path.root}/scripts/cleanup.sh"]
  }

  post-processor "manifest" {
    output     = "${local.inputs}/packer-manifest.json"
    strip_path = true
  }
}
