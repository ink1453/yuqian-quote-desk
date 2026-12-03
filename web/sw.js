// Earlier builds registered a cache-first worker at the site root. This replacement
// clears its caches and unregisters itself so stale scripts and queue data cannot be reused.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("yuqian-desk-root-")).map((key) => caches.delete(key)));
    await self.registration.unregister();
  })());
});
