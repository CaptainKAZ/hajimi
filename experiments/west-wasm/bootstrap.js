// SPDX-License-Identifier: Apache-2.0
// VS Code's web extension host wraps nested workers with importScripts().
// Start as a classic worker and load the module by its original absolute URL.
self.onmessage = async ({ data: { url, project } }) => {
  try {
    await import(url);
    self.onmessage({ data: project });
  } catch (error) {
    // Report through Worker.onerror so the adapter retries with a fresh worker.
    setTimeout(() => { throw error; });
  }
};
