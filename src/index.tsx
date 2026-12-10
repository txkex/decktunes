import { definePlugin } from "@decky/api";
import { staticClasses } from "@decky/ui";
import { SiJellyfin } from "react-icons/si";
import * as B from "./backend";
import { player } from "./player";
import { autoCheckUpdate, Content, setCachedState } from "./views";

export default definePlugin(() => {
  // Load saved settings and the last queue once the backend is ready.
  B.getState()
    .then((s) => {
      setCachedState(s);
      if (s.signedIn) { player.load(); player.refreshDownloaded(); }
      setTimeout(autoCheckUpdate, 20000); // after Steam has settled
    })
    .catch((e) => console.error("DeckTunes: backend not ready", e));

  return {
    name: "DeckTunes",
    titleView: <div className={staticClasses.Title}>DeckTunes</div>,
    content: <Content />,
    icon: <SiJellyfin />,
    onDismount() {
      player.stopAll();
    },
  };
});
