/**
 * Whether this server has mini-apps (`LOCAL_APPS`, docs/adr/doug-0133-mini-apps.md §5): what agents read of them in
 * fixed texts, only where a person can save one. Set at boot (`start.ts`); off until then, as the variable is.
 */
let on = false;

export function setLocalAppsOn(value: boolean) {
  on = value;
}

export const localAppsOn = () => on;

/** What the block manual adds where a page can be saved as an app: when to make one, and what a saved one can call. */
export const LOCAL_APP_MANUAL = `Mini-apps: a page a person saves and opens again from Mini-apps. When someone asks for an app or a tool to keep, send html (a spec can't be saved) and say in one line that "Salvar como app" on the card saves it, which only a person can do. To change one, call again with its block_id: the saved app gets a new version.
The page runs alone when saved, with none of a block's parts or styles but --ink, --muted, --raised, --line and data-theme: bring your own CSS (body padding, controls at least 40px high, no sideways scroll at 360px), a label on every field, and every word in the person's language. Show how each number is made, call it an estimate, and never write a client's real data in the page: use made-up examples.
In a saved app, window.contobot exists (in the conversation it doesn't, so write if (window.contobot) and keep the page working without it):
- await contobot.state.get(key) (null when empty), contobot.state.set(key, value) (null removes) and contobot.state.keys(): small JSON kept for each person apart, never shared with the team. At most 100 keys and 64 KB in all. Declare "state" in uses. Never passwords, keys, CPF or CNPJ.
- await contobot.connectors.list() and contobot.connectors.call(connector, tool, args): reads a connected service live, with your access. Declare each tool in uses as "connector:tool" (your github_list_issues is "github:list_issues"). Only tools that read run: one that creates, changes, sends or deletes is always refused, and so is one we can't tell. For a change, the person asks you here.
Both reject with an Error: catch it, show a short sentence and keep what is on the screen. Load once on opening and on an "Atualizar" button, never in a loop.
Example: {"title":"Meta do mês","uses":["state"],"html":"<style>body{font:16px system-ui;padding:16px;color:var(--ink)}input{height:40px;font:inherit}</style><label>Meta <input id=m type=number></label><script>const m=document.getElementById('m'),app=window.contobot;if(app)app.state.get('meta').then(v=>{if(v!==null)m.value=v}).catch(()=>{});m.oninput=()=>{if(app)app.state.set('meta',m.value).catch(()=>{})}</script>"}`;

/** What `show_block` says of them before its manual is read. */
export const LOCAL_APP_HINT =
  " Asked for an app to keep and reopen: read the manual first, then send `html`, which a person saves as a mini-app.";
