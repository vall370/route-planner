# Route planner

A React web app for your phone. Take photos of your stop list (or labels, or a screen), and it reads each stop's number, name and address, finds the addresses in Kartverket's address register, and draws the driving route in stop-number order on the norgeskart.no map.

## What it does

- **Photos to stops.** Take a photo or choose several at once. Each stop's number, name and address are read and added to the list.
- **Two ways to read photos** (set in Settings):
  - *Built-in text reader* (default). Free and runs in your browser using Tesseract OCR with Norwegian language data. Works best on clear, printed lists photographed straight on.
  - *Claude*. Much more accurate with labels, screens, handwriting and messy photos. It needs your own Anthropic API key from console.anthropic.com, which is stored only in your browser. Each photo is billed to your Anthropic account.
- **Addresses.** Every address is looked up in Kartverket's open address API (`ws.geonorge.no/adresser/v1`), the same register norgeskart.no searches. If an address can't be found, you can edit it or tap the map to place the stop yourself.
- **Map.** Kartverket's topographic map (`cache.kartverket.no`), the same map as norgeskart.no, in colour or grey.
- **Route.** The app draws the driving route through the stops in stop-number order, with an optional start point (an address, your GPS position, or a pin on the map) and an optional return to start. You also get the total distance, the drive time and the leg to each stop. Routing uses OSRM with OpenStreetMap roads.
- **Navigate.** Each stop has a button that opens turn-by-turn directions to it in Google Maps.
- **Editing.** You can edit, delete (with undo) and add stops by hand. Everything is saved on your phone between visits.

## Put it online (no coding needed)

The app has to run from a normal web address, because the map, the address lookup and the routing all load from Kartverket and OSRM. `dist/index.html` is the whole app in one file.

**Netlify Drop (easiest):** go to https://app.netlify.com/drop, then drag the `dist` folder onto the page. You get a link right away. Making a free account keeps the link permanent.

**GitHub Pages:** create a repository and upload `dist/index.html` as `index.html`. Then go to Settings → Pages, choose "Deploy from a branch" and pick `main`.

**Vercel / Cloudflare Pages:** import the project. The build command is `npm run build` and the output folder is `dist`.

On your phone, open the link and choose **Add to Home Screen**, so it opens like an app.

## Run it on your computer

```bash
npm install
npm run dev        # opens on http://localhost:5173 (and on your local network, for testing on your phone)
npm run build      # makes dist/index.html
```

## Files

```
src/App.jsx          screens, stop list, settings
src/MapView.jsx      Leaflet map with Kartverket tiles, pins, route line
src/lib/extract.js   reading photos (Claude or Tesseract) and turning text into stops
src/lib/geocode.js   Kartverket address lookup
src/lib/route.js     OSRM driving route (splits long routes into chunks)
```

## Good to know

- **Stop order** follows the stop numbers. Stops without a number go last. To change the order, edit a stop's number.
- **The built-in reader** downloads about 3 MB the first time it is used (the OCR engine and Norwegian language data, from jsDelivr), then works much faster. If a photo reads badly, open "Text read from the last photo" at the bottom to see what it saw. Better light, a straight-on angle, or switching to Claude all help.
- **Routing server.** The public OSRM server (`router.project-osrm.org`) is free for light personal use, with no guarantees. You can point the app at your own OSRM server in Settings.
- **Map credits.** The map is © Kartverket, and its open data requires attribution. That credit, along with the OSRM and OpenStreetMap credits, is shown on the map.
- **Privacy.** Addresses are sent to Kartverket (lookup) and to the routing server. Photos are only sent anywhere if you choose Claude, and then they go only to Anthropic. The built-in reader keeps photos on your phone.
