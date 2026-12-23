# Building Mugen Studio

This is for people who want to work on the code. Just want to use the app? [Download it](https://github.com/energyjp/mugen-studio/releases/latest) instead.

Each release goes up here as one snapshot. I work on it somewhere else, so I might not merge pull requests. Forks are welcome.

## What's here

| Folder | What it is |
|---|---|
| `app/` | The program. A Node.js server (`server.js` and the files next to it) and the pages it serves (`public/`). |
| `app/starter/` | Kung Fu Man and a stage, copied into `Content\default` the first time you start the Studio. |
| `app/addons/` | Add-ons: the Training frame meter and the Japanese move name font. |
| `app/hostkit/` | The online server a host puts on their own Cloudflare account. |
| `studio-go/` | The window (`MugenStudio.exe`) and the updater, in Go. |
| `scripts/` | Builds the two exes. |

Two things aren't in here, so take them from the release zip: the `app\Dependencies` folder (about 175 MB of engines and game data) and the two `.exe` files.

## Run it from source

1. Download the latest release and extract it.
2. Copy its `app\Dependencies` folder into the `app` folder here.
3. With [Node.js](https://nodejs.org/) 24, run:

   ```
   node app/server.js 8934
   ```

4. Open http://localhost:8934/studio.html

To use the real window instead, copy `MugenStudio.exe` and `app\studio-server.exe` from the zip to the same spots here and double-click `MugenStudio.exe`.

## Build the exes

```
node scripts/build-app.js
```

That makes both:

- `MugenStudio.exe` needs [Go](https://go.dev/) 1.23 or later.
- `app\studio-server.exe` needs Node.js 24. It downloads [postject](https://github.com/nodejs/postject) through `npx` while it builds.

Only want the server? Run `node scripts/build-exe.js`.

## The engines

- **Website games** run on my web version of Ikemen GO. The source is at [energyjp/ikemen-go-web](https://github.com/energyjp/ikemen-go-web).
- **Desktop games** run on Ikemen GO's own Windows build from its modern-input branch, not changed at all. It's `app\Dependencies\Ikemen_GO-modern-input-windows.zip`.
