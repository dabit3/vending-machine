# Archived native apps

The [Android](android/) and [iOS](ios/) projects are for reference only. Their build notes are historical, and the clients may still connect to production. Use the [web app](https://trydevin.ai) on desktop and mobile.

To recover both projects at their original paths without changing your checkout, export the [last snapshot before archival](https://github.com/dabit3/vending-machine/tree/9918b707818c018aab1cb6031b4ecf2cdceb2516) from the repository root:

```sh
git archive --format=zip -o trydevin-native.zip 9918b707818c018aab1cb6031b4ecf2cdceb2516 android ios
```
