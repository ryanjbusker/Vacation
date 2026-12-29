# Mobile & App Store path

WanderWeight’s planner (`planner/`) is a **mobile-first Progressive Web App**:

- Web app manifest (`planner/public/manifest.webmanifest`)
- Service worker offline shell (`planner/public/sw.js`)
- Touch-friendly controls and a phone-friendly step / bottom-sheet layout

You can install it from the browser (Add to Home Screen / Install app) today.

## Later: Capacitor → App Store

Do **not** add Capacitor or native Xcode/Android projects until you are ready to ship a store build. When you are:

1. Build the web app: `cd planner && npm run build` (output in `planner/dist`).
2. `npm create @capacitor/app` (or `npx cap init`) with **webDir** pointing at `planner/dist`.
3. `npx cap add ios` (and optionally `android`).
4. Open the iOS project in Xcode, set signing / bundle ID, icons, and privacy strings.
5. Test on a device / TestFlight, then submit to App Review.

Keep UI logic in the Vite SPA (no Capacitor plugins required for the core planner). Prefer Capacitor Preferences / Filesystem only if you outgrow `localStorage` for saved trips.

## Design constraints for store readiness

- Bottom navigation / step flows work at ~390px width.
- Sliders have large touch targets (≥44px).
- Offline shell loads the app chrome; live discovery still needs network for `/api/*`.
