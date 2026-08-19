# Panorama

A tiny web app for looking at iPhone panoramas the way they deserve: filling the whole
screen, panned by swiping or by turning the phone. The Photos app only shows them as a
thin letterboxed strip.

**Use it:** https://urban-eriksson.github.io/panorama-viewer/ — open in Safari on the
iPhone, then _Share → Add to Home Screen_ for the full-screen version.

Everything runs on the phone. Photos are opened locally and never uploaded.

## How it works

- Pick one or more panoramas from Photos (the native picker; there is no way for a web
  app to browse the library itself).
- Each opens at full screen height. Swipe to pan, pinch or double-tap to zoom, tap to hide
  the controls, use the arrows to move between pictures.
- **Motion** maps the phone's real heading to the picture, so you pan by turning around.
  iOS asks for orientation access the first time. Dragging while motion is on nudges the
  anchor rather than fighting the sensor.

## Development

```sh
npm install
npm run dev        # http://localhost:5173, also on the LAN for phone testing
npm run build      # typecheck + production build to dist/
npm run icons      # regenerate PNG icons from public/icon.svg
```

Plain Vite + TypeScript, no framework. `vite-plugin-pwa` generates the manifest and
service worker. Pushes to `main` deploy to GitHub Pages via Actions.

Motion mode has one tunable worth knowing about: `DEGREES_PER_HEIGHT` in
`src/viewer.ts` — how many degrees of the real world one image-height covers. Raise it
if turning pans too far, lower it if it pans too little.

## Roadmap

- Sharing: send a panorama over WhatsApp with a link to this app (no backend), later
  maybe hosted links.
- Real 360° (equirectangular) mode if the need arises.
