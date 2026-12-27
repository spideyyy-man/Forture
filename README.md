# Forture

A screen recording and editing studio for macOS, Windows and Linux: record, add automatic
zoom and cursor smoothing, edit on a timeline and export.

## Download

From the [latest release](https://github.com/spideyyy-man/Forture/releases/latest):

- **Windows 10/11 (64-bit):** [FortureSetup.exe](https://github.com/spideyyy-man/Forture/releases/latest/download/FortureSetup.exe)
- **Mac with Apple Silicon (M1 or newer), macOS 13+:** [Forture-mac-arm64.dmg](https://github.com/spideyyy-man/Forture/releases/latest/download/Forture-mac-arm64.dmg).
  Intel Macs are not supported.

The apps are not signed with a paid certificate, so the system warns the first time:

- **Windows:** choose **More info**, then **Run anyway**.
- **Mac:** drag Forture to Applications and open it once, then go to **System Settings › Privacy &
  Security** and choose **Open Anyway**. Allow Screen Recording when asked, then reopen Forture.

## Development

```bash
pnpm install
pnpm start         # dev mode
pnpm lint
pnpm test:all
pnpm make          # build installers
```

See [FEATURES.md](./FEATURES.md) for what the app does.

## License

[GNU AGPL v3.0 or later](./LICENSE). If you distribute a modified version, you must share its
source under the same license. See [NOTICE.md](./NOTICE.md) and
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). The videos you make are yours.
