// SPDX-License-Identifier: Apache-2.0
export function test() {
  return new Promise((resolve, reject) => {
    const worker = new Worker('./fixture.js', { type: 'module' });
    worker.onerror = (e) => {
      worker.terminate();
      reject(Error(e.message));
    };
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.error) reject(Error(data.error));
      else resolve(data);
    };
    worker.postMessage(location.search.slice(1));
  });
}
