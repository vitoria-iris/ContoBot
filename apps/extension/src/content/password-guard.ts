/** `password-guard.ts` put in a page by `chrome.scripting`: before a mark, and before a picture in every frame. */
import { installPasswordGuard } from "../password-guard";

installPasswordGuard(window);
