"use client";

import type { MediaStreamLike, VideoAdapter } from "@samajh/scanner-core";

/**
 * The real `<video>` element behind the injectable `VideoAdapter`.
 *
 * The interesting part is `waitForMetadata`. Listening for `loadedmetadata`
 * alone deadlocks whenever the event fired before the listener was attached —
 * a real race on a fast connection — so the current `readyState` is checked
 * first. And the wait always has a deadline, because the failure this whole
 * module exists to prevent is a promise that never settles.
 */
export function domVideoAdapter(video: HTMLVideoElement): VideoAdapter {
  return {
    attach(stream: MediaStreamLike) {
      video.srcObject = stream as unknown as MediaStream;
    },

    waitForMetadata(timeoutMs: number): Promise<boolean> {
      // HAVE_METADATA or better, and dimensions actually published.
      if (video.readyState >= 1 && video.videoWidth > 0) {
        return Promise.resolve(true);
      }

      return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          video.removeEventListener("loadedmetadata", onMetadata);
          video.removeEventListener("loadeddata", onMetadata);
          resolve(ok);
        };
        const onMetadata = () => finish(true);
        const timer = setTimeout(() => finish(false), timeoutMs);

        video.addEventListener("loadedmetadata", onMetadata);
        // Some iOS builds reach HAVE_CURRENT_DATA without a separate
        // loadedmetadata event on a live stream.
        video.addEventListener("loadeddata", onMetadata);
      });
    },

    play: () => video.play(),
    dimensions: () => ({ width: video.videoWidth, height: video.videoHeight }),
    readyState: () => video.readyState,

    detach() {
      video.srcObject = null;
    },
  };
}
