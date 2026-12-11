"""Keep the newest main image per day, up to five publication days."""

import json
import os
import re
import subprocess
import time

PUBLICATION = re.compile(r"main-(\d{8})T(\d{6})-(\d+)-(\d+)")
ALIASES = {"main", "latest"}


def tags(version):
    return version.get("metadata", {}).get("container", {}).get("tags", [])


def order(tag):
    match = PUBLICATION.fullmatch(tag)
    return tuple(map(int, match.groups())) if match else None


def obsolete_versions(versions, current_digest):
    current = next(
        (v for v in versions if v["name"] == current_digest and "main" in tags(v)),
        None,
    )
    if current is None:
        raise ValueError("GHCR ainda não mostra a versão publicada com a tag main.")
    publications = []
    for version in versions:
        version_tags = tags(version)
        markers = [marker for tag in version_tags if (marker := order(tag))]
        if markers:
            publications.append((max(markers), version))
    current_markers = [marker for tag in tags(current) if (marker := order(tag))]
    if not current_markers:
        raise ValueError("GHCR ainda não mostra a identificação da publicação atual.")

    # Count the live image first even if a delayed API response reordered versions.
    retained_days = {max(current_markers)[0]}
    for marker, version in sorted(publications, key=lambda item: item[0], reverse=True):
        if version["id"] == current["id"]:
            continue
        if marker[0] not in retained_days and len(retained_days) < 5:
            retained_days.add(marker[0])
            continue
        # A digest can have aliases from a release, develop or another publisher.
        if all(order(tag) for tag in tags(version)):
            yield version["id"]


def gh(*args):
    return subprocess.check_output(["gh", "api", *args], text=True)


def list_versions(owner, package):
    # User-scoped packages may be private even when the repository is public.
    path = f"packages/container/{package}/versions"
    endpoints = [f"users/{owner}/{path}", f"user/{path}"]
    for endpoint in endpoints:
        try:
            pages = json.loads(gh("--paginate", "--slurp", endpoint + "?state=active&per_page=100"))
            return endpoint, [version for page in pages for version in page]
        except subprocess.CalledProcessError:
            if endpoint == endpoints[-1]:
                raise


def main():
    owner, package = os.environ["GITHUB_REPOSITORY"].lower().split("/")
    expected_digest = os.environ["PUBLISHED_DIGEST"]
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", expected_digest):
        raise ValueError("Digest da publicação inválido.")
    for attempt in range(6):
        endpoint, versions = list_versions(owner, package)
        try:
            obsolete = list(obsolete_versions(versions, expected_digest))
            break
        except ValueError:
            if attempt == 5:
                raise
            time.sleep(5)

    for version_id in obsolete:
        # Recheck tags before deleting the digest. Aliases can change after listing.
        path = f"{endpoint}/{version_id}"
        version = json.loads(gh(path))
        version_tags = tags(version)
        if version_tags and not ALIASES.intersection(version_tags) and all(
            order(tag) for tag in version_tags
        ):
            print(f"Removendo publicação antiga do GHCR: {version_id}", flush=True)
            gh("--method", "DELETE", path)


if __name__ == "__main__":
    main()
