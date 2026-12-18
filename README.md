# 💧 Rain.io

You're a raindrop running down an endless pane of glass at night. Drink water to stay alive and grow. Absorb smaller drops and avoid bigger ones. Rain showers bring fresh water. Your score is all the water you drink.

```
rain-io/
├─ server.js              Node server: serves /public and runs the game over WebSockets (/ws)
├─ package.json           one dependency: ws
└─ public/                the browser client. These files are all you upload to a static host.
   ├─ index.html          UI and HUD. The RAIN_SERVER setting is in here.
   ├─ shared/sim.js       game rules. The server uses it, and so does the browser in offline mode.
   └─ js/renderer.js      WebGL2 glass, water and bokeh shaders
      js/client.js        networking, interpolation, input, HUD, sound
      js/intro.js         the opening shot: a raindrop falls out of the sky onto the window
```

## How it plays

| | |
|---|---|
| **Intro** | Pressing Fall plays a short shot (about 3.5 s): your raindrop forms inside a cloud, falls out of its base over fields far below, then the camera swings round behind a window, the glass rushes past the lens and the drop splats onto it. The drop stays in the middle of the screen the whole time; only the camera moves. You join the game the moment it lands, and the camera pulls back until the drop is game-sized. City scenery gets a night version with street lights. Tap, click, Space or Enter skips to the landing. Add `?nointro` to the address to switch it off. |
| **Goal** | Drink as much water as you can. The leaderboard and the big HUD number show **water drunk**: everything you have swallowed since you spawned, droplets and absorbed drops alike. Your best is saved in the browser. |
| **Size** | Your **size** is the water you still carry (shown under the score, and as the bar). It decides how fast you run, who you can swallow, how fast you leak and how wide your trail and the beads it leaves are. Leaking makes you shrink, but your score never goes down. |
| **Steer** | Mouse (the drop heads toward the cursor, up to about 60° from straight down). Pressing **A/D** or **←/→** takes over at once; really moving the mouse takes it back. |
| **Phones** | Hold the phone upright and **tilt it left or right** to steer . Steering follows a curve: the first ~10° only nudge the drop, so you can run straight and make fine corrections, and it turns harder the further you tilt, fully at 28°. Tilting also moves the background as if the phone were a pane of glass turned in front of a scene that stays put: the far scene slides a long way against the tilt (forward and back too, measured from how you normally hold the phone) and nearer layers slide less, for a 3D look. **Tap anywhere to dash.** Tilt needs an https address (like the Render one); without it, or if the phone has no sensor, you steer by dragging and a quick tap still dashes. The game goes fullscreen when you press Fall. |
| **Vibration** | On Android, short vibrations tick when you swallow water (longer for bigger drops), now and then during a shower, on a dash, when you absorb someone, on thunder and when you die. Switch it off in the menu. iPhones don't let websites vibrate. |
| **Running** | Drops run at a **steady speed that grows with size**: about 140 at the start (30), 190 at 100, 300 at 400 and 430 at 1000. Only a nearly dry drop slows down, from size 20 down to a crawl just before it evaporates at 8. Big drops turn more slowly. Paths wander slightly left and right on their own. |
| **Trails** | Every running drop leaves a wet rivulet that dries in 20 s. Run along **someone else's** trail (roughly in its direction) and you get up to 70 % faster and lose up to half as much water. Trails never steer you. You have to be right on a trail to start riding it, but you only leave it once it is clearly out from under your drop for a quarter second, so small steering corrections don't kick you off and you can't flicker in and out. Crossing a trail at an angle does nothing. The HUD shows 💨 while you ride one. |
| **Paused** | The game and its sound stop while the tab is hidden or not focused (another app, another tab, another window). Offline the whole world freezes. Online the shared world goes on for everyone else, so your drop keeps running, straight down. |
| **Runners** | Every few seconds a small drop breaks loose somewhere near you, runs down drawing a fresh trail, and stops at its end as water you can collect. Every trail has a drop at its end: players who evaporate or leave also leave one behind. |
| **Water** | You constantly leak water, and big drops leak much faster. Below size 8 you evaporate. |
| **Droplet sizes** | Water on the glass ranges from tiny beads to puddles of 30. Every droplet you touch is swallowed, and you get exactly its water, so big ones are worth a lot and tiny ones a little. Uncollected droplets evaporate after 50–110 s. |
| **Dash** | **Right-click**, **Shift** or **Space**; on phones, tap the screen. A burst of twice your speed that costs 7 % of your water instantly and drains faster while it lasts (0.7 s). 4 s cooldown. |
| **Beads** | 35 % of the water you lose stays behind as small beads along your rivulet that anyone following you can pick up. They dry after 9 s. |
| **Absorbing** | You must be at least 15 % bigger than another player and get 60 % of their water. Green drops are edible, red drops are dangerous. You get 5 s of spawn protection and always spawn away from big drops. |
| **Showers** | Every 9 to 18 s a shower starts somewhere and drops around 450 fresh droplets. Arrows and the minimap point to it. About 1100 droplets also condense across the glass, plus 55 per player, always filling the emptiest spots first. |
| **Never a desert** | You spawn somewhere safe with plenty of water right below you. While you play, condensation keeps forming in the area ahead of you whenever fewer than 16 droplets are left there. That only applies up to 400 water: giants have to hunt. |
| **World** | 4000 × 4000 and wraps on both axes, so the glass never ends |

**Sceneries:** 🌲 Forest, 🌃 City, or 📷 **See-through**, which shows the phone's back camera behind the glass so the phone looks transparent. It zooms the camera so the picture matches what you'd see through a phone-sized pane of glass held about 30 cm away (roughly 5× on a typical phone). Phones with several back cameras switch to the telephoto lens on their own when asked for that zoom; what the camera can't zoom, the game crops. A **Camera zoom** slider in the menu fine-tunes it. The camera needs an https address and permission; without it the game falls back to the forest.

Balance values are all in `CFG` at the top of `public/shared/sim.js`. After changing them, restart the server.

---

## 1. Run it locally (Node 18 or newer)

```powershell
cd rain-io
npm install
npm start
```

Open **http://localhost:3000**. Bots fill the room up to 10 drops, and 6 bots always stay however many people join. Change this with `$env:BOTS=12; $env:BOTS_MIN=8; npm start`, or turn bots off with `$env:BOTS=0; $env:BOTS_MIN=0; npm start`.

**Test multiplayer on one PC:** open the URL in two browser windows side by side, not two tabs. Browsers pause background tabs, so a tab you're not looking at stops sending input.

**Offline mode:** if no server is reachable (for example when you double-click `index.html`, or with `?offline=1`), the game runs the same simulation in the browser with bots.

## 2. Play with coworkers in the office (same network)

1. Run `npm start` on one PC. It prints the address others can use, such as `http://10.0.0.7:3000`.
2. Send that address to your coworkers. They open it in a browser: nothing to install, and phones work too.
3. Keep the terminal (and the PC) running while you play. Everyone shares one world, bots included.

If coworkers can't connect:
- **Firewall:** the first time, Windows Firewall asks about Node.js. Allow it for the network type you're on (the office network is often marked *Public*).
- **Guest / isolated Wi-Fi:** many office Wi-Fis block devices from talking to each other. Use the same wired network, or use the tunnel in section 3, which works from anywhere.
- **Wrong address:** `npm start` lists every adapter. Use the one on the office network (not a hotspot address like `192.168.137.x`).

## 3. Quick test over the internet (no hosting needed)

Use a tunnel from your PC. Both of these handle WebSockets:

```powershell
# Cloudflare quick tunnel: free, no account. Prints a https://xxxx.trycloudflare.com URL
winget install Cloudflare.cloudflared
cloudflared tunnel --url http://localhost:3000
```

or `ngrok http 3000` (needs a free account). Send the URL to friends. It works as long as your PC and the tunnel keep running.

## 4. Free hosting on Render (always reachable, no PC needed)

[Render](https://render.com)'s free plan runs the whole game (page, bots and multiplayer) on one free web service. No credit card needed. The repository already contains a `render.yaml` blueprint that sets everything up.

1. Put this folder (`package.json` at the top level, `node_modules` excluded) into a GitHub or GitLab repository. It can be private.
2. On render.com, sign up and choose **New + → Blueprint**, then pick the repository. Render reads `render.yaml`: free plan, `npm install`, `npm start`, health check on `/health`, 10 bots with at least 6 always present, 20 ticks/s.
3. After the first build (a minute or two) you get an address like `https://rain-io-xxxx.onrender.com`. Send it to coworkers. Every push to the repository redeploys automatically.

Things to know about the free plan:
- **It sleeps when nobody plays.** After 15 minutes without page loads or game messages it spins down. The next visitor waits about a minute while it wakes up, then everything works normally. Players in a game keep it awake.
- **The world restarts** when it sleeps or redeploys: the leaderboard and drops reset. Nothing else is stored, so nothing is lost.
- **Small machine:** 0.1 CPU and 512 MB. A tick costs about 1 ms on a desktop, so 10–15 players plus bots fit comfortably at 20 ticks/s. If it ever stutters, lower `TICK` or `BOTS` in the Render dashboard (Environment tab).
- Free limits and plans change. Check render.com/docs/free for the current rules.

## 5. Putting it on your webspace

Most normal webspaces (Apache/PHP shared hosting like IONOS, Strato, all-inkl, Hostinger basic) **only serve files**. They can't keep a Node.js process with an open WebSocket running. That gives you two options:

### Option A: your hosting supports Node.js apps
Some plans can run Node apps (cPanel "Setup Node.js App", Plesk "Node.js", or SSH access with a process manager).
1. Upload the whole `rain-io` folder (without `node_modules`).
2. Set the startup file to `server.js` and run `npm install`.
3. The host sets `PORT`, and the server reads it.
4. Your site must proxy WebSockets on `/ws`. Passenger and Plesk do this. Behind nginx you need:
   ```nginx
   location / {
     proxy_pass http://127.0.0.1:3000;
     proxy_http_version 1.1;
     proxy_set_header Upgrade $http_upgrade;
     proxy_set_header Connection "upgrade";
     proxy_set_header Host $host;
   }
   ```

### Option B (most common): page on your webspace, game server elsewhere
1. Host the server on something that runs Node and WebSockets:
   - **Render.com** (free Web Service). Connect a GitHub repo with this folder, build `npm install`, start `npm start`. The free tier sleeps after about 15 min idle, and the first visit then takes about 30 s to wake it.
   - **Fly.io** or **Railway**: similar, small cost or trial credit.
   - **A small VPS** (Hetzner or similar, a few €/month): `git clone`, `npm install`, run it with `pm2 start server.js`, and put **Caddy** in front for automatic HTTPS (`reverse_proxy localhost:3000` handles WebSockets on its own).
2. Upload **only the `public/` folder** to your webspace (for example into `/rain/`).
3. Point the page at your game server. Edit `public/index.html`:
   ```js
   window.RAIN_SERVER = 'wss://your-game-server.onrender.com/ws';
   ```
   You can also test without editing anything: `https://yoursite.de/rain/?server=wss://your-game-server.onrender.com/ws`
4. If your site uses **https** (it should), the game server must use **wss://**. Browsers block `ws://` from https pages. Render, Fly, Railway and Caddy all provide https/wss automatically.
5. Optional: only allow your own site to connect. Set the env var `ALLOWED_ORIGINS=https://yoursite.de` on the game server.

If the page can't reach the server within about 3.5 s, it falls back to offline mode, and the menu says so.

### Checklist when multiplayer doesn't connect
- Open `https://your-game-server/health`. It should show `ok`.
- Browser dev tools (F12) → Console/Network → look for a `ws`/`wss` request to `/ws`.
- Is it a mixed-content block (`ws://` from an `https://` page)? Switch to `wss://`.
- Is the proxy forwarding the `Upgrade` header? See the nginx snippet above.

---

## How the visuals work

All in `public/js/renderer.js`, WebGL2, four passes per frame:

1. **Glass map**: a 2048² texture covering the whole (wrapping) world. Red channel: drops wipe the condensation off the glass, and it fogs up again over about 10 s. Green channel: the thin rivulet each drop leaves, drying over about 20 s and drawn as a little cylinder lens with a glint.
2. **Background**: two sceneries, chosen in the menu. **Rainy forest** (default) is an overcast sky, two misty ridges, fields with rapeseed patches, a line of firs, pine trunks right outside the window, and out-of-focus leaves in front. **Night city** is six parallax layers, from the back: sky with a glowing horizon and city sprawl, a distant skyline, skyscrapers with lit windows and blinking rooftop lights, tall tower facades across the street, and two layers of out-of-focus street lights. It renders sharp at half resolution, and a separable gaussian blur chain makes a lightly blurred copy (wiped glass) and a heavily blurred 1/8-res copy (frosted glass, plus scatter and grain).
3. **Water**: every drop and droplet is splatted as a metaball into a half-float buffer that stores height, blob-local position and tint. Neighbouring drops flow together into one body of water. A resting player drop is a lumpy bead whose outline slowly creeps and sags at the bottom. A running one becomes a slug: heavy head, short neck, then a rivulet laid along the path it actually travelled. Collectible water comes in several shapes (sagging beads, stretched drops, merged pairs, lumpy clusters) and a wide range of sizes.
4. **Composite**: thick water samples the sharp background through an inverted lens, the way real droplets show the world upside down. Thin water (necks, tails, rivulets) bends it by the slope of the water surface instead, so moving drops refract all the way along. Then come the dark total-internal-reflection rim, a caustic crescent at the bottom, a specular highlight,  lightning flashes during showers, and a vignette.

The background sound is a recording of rain on a window (`public/audio/rain.mp3`, "Gentle rain on window" by eryliaa). The game crossfades its end into its start so it loops without a seam, evens out its volume, and turns it up a little inside showers. To use a different recording, replace that file. Quietly underneath plays a lo-fi track (`public/audio/music.mp3`, "Rainy Afternoon Lo-fi") filtered to sound muffled, as if from the next room; 🎵 or **N** turns just the music off. The gameplay sounds are tiny Web Audio synths: plips when you swallow water, a gulp when you absorb a drop, the dash whoosh and the death tone. **M** or the speaker button mutes everything.

## Networking notes

- The server is authoritative and runs at 30 ticks/s. Clients only send a steering value from −1 to 1, so nobody can cheat their speed or size.
- Each client gets just what's around it. Players and droplet add/remove changes are sent per tick, and the leaderboard, minimap and showers once per second.
- Clients render about 100 ms in the past and interpolate between snapshots, which keeps movement smooth with jitter.
- JSON traffic is about 6 KB/s per player (measured with a typical view size). Fine for dozens of players. For hundreds, switch to binary messages.
