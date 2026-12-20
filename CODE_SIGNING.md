# Code signing policy

BrickBrick LLC maintains Mortar. [Abhimanyu Khurana](https://github.com/abhikhur27) reviews changes and approves official releases. Builds originate in the [public package workflow](https://github.com/brickbrick-holdings/brickbrick-mortar/actions/workflows/packages.yml). Review the release notes for the signing status of each download.

The current Windows updater verifies an Ed25519 signature over the platform, version, size and SHA-256 digest before installing an update. This does not verify the publisher in Windows Explorer. The proposed sponsored signing provider is [SignPath.io](https://signpath.io/) with a certificate issued to [SignPath Foundation](https://signpath.org/). Sponsorship has not been approved. A Windows package is publisher-signed only when Windows reports a valid digital signature.

## Privacy

Mortar stores projects locally. It checks GitHub for updates and downloads optional tools and speech models when needed. Discord activity can be disabled in Settings. Project titles are private by default. Cloud sign-in, AI requests and sharing a private review communicate with the chosen service. Anyone with the private review link can see the shared clip and its comments. Keep that link private. Review videos expire after seven days.

Contact [BrickBrick LLC](mailto:contact@brick-brick.org) about privacy or release integrity.
