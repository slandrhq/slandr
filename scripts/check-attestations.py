"""Each platform of a built image has its provenance and its SBOM (0.10.0 K6, release.yml's dry run).

Reads an OCI layout (a tar, as `docker buildx build --output type=oci,dest=…` writes it, or a directory) and checks that
every platform named has an image manifest and, beside it, an attestation manifest holding an SPDX SBOM and a SLSA
provenance statement, the two the release pushes (provenance: mode=max, sbom: true). Prints what it found.
    python3 scripts/check-attestations.py <layout.tar|dir> linux/amd64 linux/arm64
"""
import json
import os
import sys
import tarfile

ATTESTATION = "attestation-manifest"
SBOM = "https://spdx.dev/Document"
PROVENANCE = "https://slsa.dev/provenance/"


def opener(where):
    if os.path.isdir(where):
        return lambda name: open(os.path.join(where, name), "rb").read()
    tar = tarfile.open(where)
    return lambda name: tar.extractfile(name).read()


def main(where, platforms):
    read = opener(where)
    blob = lambda digest: json.loads(read("blobs/" + digest.replace(":", "/", 1)))
    top = json.loads(read("index.json"))
    manifests = []
    for m in top["manifests"]:
        if m["mediaType"].endswith("image.index.v1+json") or m["mediaType"].endswith("manifest.list.v2+json"):
            manifests += blob(m["digest"])["manifests"]
        else:
            manifests.append(m)
    images = {}
    attests = {}
    for m in manifests:
        notes = m.get("annotations") or {}
        if notes.get("vnd.docker.reference.type") == ATTESTATION:
            kinds = {layer.get("annotations", {}).get("in-toto.io/predicate-type", "") for layer in blob(m["digest"])["layers"]}
            attests[notes.get("vnd.docker.reference.digest")] = kinds
        elif m.get("platform"):
            p = m["platform"]
            images["/".join(x for x in (p.get("os"), p.get("architecture"), p.get("variant")) if x)] = m["digest"]
    problems = []
    for want in platforms:
        digest = images.get(want)
        if not digest:
            problems.append(f"{want}: no image manifest (found {', '.join(sorted(images)) or 'none'})")
            continue
        kinds = attests.get(digest, set())
        has_sbom = SBOM in kinds
        has_provenance = any(k.startswith(PROVENANCE) for k in kinds)
        print(f"{want} {digest}: SBOM {'yes' if has_sbom else 'NO'}, provenance {'yes' if has_provenance else 'NO'} ({', '.join(sorted(kinds)) or 'no attestation manifest'})")
        if not has_sbom:
            problems.append(f"{want}: no SPDX SBOM attestation")
        if not has_provenance:
            problems.append(f"{want}: no SLSA provenance attestation")
    for p in problems:
        print(f"::error::{p}")
    return 1 if problems else 0


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    sys.exit(main(sys.argv[1], sys.argv[2:]))
