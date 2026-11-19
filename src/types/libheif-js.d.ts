// libheif-js ships no types for its wasm bundle; heic-worker.ts (its only
// importer) describes the few members it uses.
declare module "libheif-js/wasm-bundle.js" {
  const libheif: unknown;
  export default libheif;
}
