# Mobile and App Store path

WanderWeight is currently an installable Progressive Web App. The planner in `planner/` ships a web app manifest, PNG icons, and a service worker that caches the app shell for offline use. Saved trips stay available offline; discovery and itinerary generation need a network connection.

## How the frontend is prepared

- `planner/src/lib/api.js` is the only place that calls the backend. Set `VITE_API_BASE` to the deployed Netlify origin when the app runs inside a native shell.
- `planner/vite.config.js` accepts `VITE_BASE=./` so the build works from a native app bundle.
- The service worker is skipped inside a Capacitor shell.
- The layout is mobile-first, with large touch targets and safe-area padding.

## Path to the App Store

1. Build the web assets for native use: `cd planner && VITE_BASE=./ VITE_API_BASE=https://buskers-vacation.netlify.app npm run build`.
2. Add Capacitor (`@capacitor/core`, `@capacitor/cli`, `@capacitor/ios`) with `webDir` set to `dist`, then run `npx cap add ios`.
3. Allow the Capacitor origin (`capacitor://localhost`) on the `/api/*` functions and add rate limiting for public traffic.
4. Join the Apple Developer Program, set the bundle ID and signing in Xcode, and add the app icon, privacy policy, and App Store privacy details.
5. Test on a device and through TestFlight, then submit for App Review.
