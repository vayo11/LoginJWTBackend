# Isolated V3 runtime test artifacts

These frozen artifacts are for the existing isolated test task only. They are not a deployment, release, application update, or authorization to contact production services. This branch must not be merged into main or develop or used as an Azure deployment source.

Files:
- crossservice-runtime-20261014.zip: 145962 bytes; SHA-256 59b6b00f61f3288eb216413f96871efa7f64e3ecdfb593bada99b583212270f7.
- v3-full-runtime-harness-20261014.zip: 73640 bytes; SHA-256 5796b6b51c3f13fdb018de728078e55e47e73f21116967118890aaf83f4818c2.
- safe_extract_crossservice.py and extract_v3_bundle.py are the reviewed standard-library-only extraction helpers, supplied outside the ZIPs for verification before use.
- SHA256SUMS authenticates the two ZIPs and both helpers against the independently supplied hashes.

Fetch the exact artifact commit into the existing isolated workspace without changing its current checkout. Verify the ZIP byte lengths and all SHA256SUMS entries before running either helper. Do not read secrets or inherit production configuration. Use new, nonexistent extraction destinations outside the application checkout; never merge the archives into a nonempty directory.

Safe extraction only, after hash verification:

    python3 safe_extract_crossservice.py crossservice-runtime-20261014.zip /absolute/new-crossservice-directory
    python3 extract_v3_bundle.py v3-full-runtime-harness-20261014.zip 5796b6b51c3f13fdb018de728078e55e47e73f21116967118890aaf83f4818c2 /absolute/new-v3-harness-directory

The cross-service archive has 39 regular files, including its safe extraction manifest; its 38 payload hashes must all match. The V3 archive has 19 regular files, including SHA256.json; its 18 listed hashes must all match. Reject unsafe names, links, duplicates, unlisted members, wrong sizes, or wrong hashes.

Receiving or extracting these artifacts does not run their tests. Preserve the frozen archives and source hashes. Follow the reviewed task instructions and dependency/runtime gates separately. Node 20 is pinned to v20.20.2. The frozen cross-service adapter intentionally has no Node 22 pin: only a separately reviewed execution copy may pin the verified official v22.23.3 binary. Do not relax guards or edit frozen application code. Preserve existing baseline auth, SQL evidence, and isolated MySQL lifecycle.

The full V3 Python/Job harness remains a separate phase. Python 3.12 diagnostic coverage is not Python 3.10 Azure parity. Do not repeat or bypass the denied Python 3.10 download, and do not install or execute the full V3 harness until its separate environment/dependency gates are explicitly cleared.
