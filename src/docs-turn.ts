// The map on the docs' "A turn, step by step" page (docs/site/turn.md): the service, the PDS, runners
// and model providers, drawn in SVG where the page's Markdown says <!-- turn-map -->. docs.js turns
// the steps under it into a stepper and lights up the parts of the map each step uses; without
// scripts, the map and every step are simply on the page.

/** The parts of the map each step uses, by the step heading's id. */
const STEPS: Record<string, { nodes: string[]; edges: string[] }> = {
  'you-press-send': { nodes: ['browser', 'web'], edges: ['browser'] },
  'the-service-opens-the-agent': { nodes: ['web', 'statefile', 'stores', 'pds'], edges: ['pds'] },
  'checks-before-anything-is-saved': { nodes: ['web', 'runs'], edges: [] },
  'your-message-becomes-a-record': { nodes: ['stores', 'pds', 'runs'], edges: ['pds'] },
  'the-page-starts-polling': { nodes: ['browser', 'web', 'runs'], edges: ['browser'] },
  'building-the-prompt': { nodes: ['loop', 'stores'], edges: [] },
  'calling-the-model': { nodes: ['loop', 'runs', 'models'], edges: ['models'] },
  'the-model-asks-for-a-tool': { nodes: ['loop', 'stores', 'pds'], edges: ['pds'] },
  'asking-you-first': { nodes: ['runs', 'web', 'browser'], edges: ['browser'] },
  'handing-the-call-to-your-computer': { nodes: ['hub', 'runner'], edges: ['runner'] },
  'your-computer-runs-it': { nodes: ['runner', 'hub'], edges: ['runner'] },
  'recorded-and-round-again': { nodes: ['stores', 'pds', 'loop'], edges: ['pds'] },
  'the-answer': { nodes: ['loop', 'stores', 'pds', 'runs', 'browser'], edges: ['pds', 'browser'] },
}

/** Steps that repeat for every tool call: their dots are dashed. */
const LOOP = ['building-the-prompt', 'calling-the-model', 'the-model-asks-for-a-tool', 'asking-you-first', 'handing-the-call-to-your-computer', 'your-computer-runs-it', 'recorded-and-round-again']

const STYLE = [
  '.turn-map{margin:1.5rem 0;overflow-x:auto;border-top:1px solid var(--hair);border-bottom:1px solid var(--hair);padding:.5rem 0}',
  '.turn-map svg{display:block;width:100%;min-width:640px;height:auto}',
  '.turn-map text{font-family:inherit;fill:var(--fg)}',
  '.turn-map .t{font-size:14px;font-weight:500}.turn-map .s{font-size:11.5px;fill:var(--muted)}',
  '.turn-map .f{font-size:10.5px;fill:var(--faint);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}',
  '.turn-map .big{font-family:Comfortaa,inherit;font-size:17px}',
  '.turn-map .region{fill:var(--tint);stroke:var(--line);stroke-width:1}',
  '.turn-map .region-label{font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;fill:var(--muted);font-weight:500}',
  '.turn-map [data-node] rect{fill:var(--bg);stroke:var(--line);stroke-width:1}',
  '.turn-map .edge{stroke:var(--line);stroke-width:1.5;fill:none}.turn-map .edge-label{font-size:10.5px;fill:var(--muted)}',
  '.turn-map [data-node],.turn-map .edge,.turn-map .edge-label{transition:opacity var(--fast)}',
  '.turn-map.stepping :is([data-node],.edge,.edge-label){opacity:.32}',
  '.turn-map.stepping :is([data-node],.edge,.edge-label).on{opacity:1}',
  '.turn-map [data-node].on rect{stroke:var(--fg);stroke-width:1.5;fill:var(--tint2)}',
  '.turn-map .edge.on{stroke:var(--fg);stroke-dasharray:6 5;animation:turn-flow .9s linear infinite}',
  '@keyframes turn-flow{to{stroke-dashoffset:-22}}',
  '@media (prefers-reduced-motion:reduce){.turn-map .edge.on{animation:none}}',
  '.turn-map figcaption{font-size:.82rem;color:var(--muted);margin-top:.4rem}',
  // The stepper docs.js makes of the steps.
  '.turn-stepper{max-width:44rem;border:1px solid var(--line);border-radius:18px;padding:.25rem 1.25rem 1.1rem}',
  '.turn-stepper .turn-step>h3{margin-top:1rem}',
  '.turn-controls{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.75rem;margin-top:1rem}',
  '.turn-controls .count{font-size:.8rem;color:var(--muted);font-variant-numeric:tabular-nums}',
  '.turn-dots{display:flex;flex-wrap:wrap;gap:6px}',
  '.turn-stepper .turn-dots button.dot{width:22px;min-width:0;height:22px;min-height:0;padding:0;line-height:1;font-size:.68rem;font-variant-numeric:tabular-nums;border-color:var(--line);color:var(--muted)}',
  '.turn-stepper .turn-dots button.loop{border-style:dashed}',
  '.turn-stepper .turn-dots button[aria-current="step"]{background:var(--fg);color:var(--bg);border-color:var(--fg)}',
  '.turn-btns{display:flex;gap:.5rem}.turn-btns .next{background:var(--fg);color:var(--bg);border-color:var(--fg)}.turn-btns .next:hover{background:var(--fg);color:var(--bg);opacity:.86}',
].join('')

const box = (node: string, x: number, y: number, w: number, h: number, lines: [cls: string, text: string][]) =>
  `<g data-node="${node}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/>` +
  lines.map(([cls, text], i) => `<text class="${cls}" x="${x + 14}" y="${y + 26 + i * 18}">${text}</text>`).join('') +
  `</g>`

const SVG =
  `<svg viewBox="0 0 900 590" role="img" aria-labelledby="turn-map-title"><title id="turn-map-title">Your browser and Discord talk to the Languid service. The service writes records to the PDS, calls model providers, and hands tool calls to runners on your computers, which connect out to it.</title>` +
  `<defs><marker id="turn-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9" fill="none" stroke="var(--muted)" stroke-width="1.5"/></marker></defs>` +
  `<rect class="region" x="250" y="14" width="400" height="436" rx="18"/>` +
  `<text class="big" x="268" y="42">The Languid service</text>` +
  `<text class="s" x="268" y="60">languid-nimbus · one server · never stops</text>` +
  `<rect class="region" x="250" y="488" width="400" height="92" rx="18"/>` +
  `<text class="region-label" x="268" y="510">Your computers</text>` +
  `<path class="edge" data-edge="browser" d="M190,102 L265,102" marker-start="url(#turn-arr)" marker-end="url(#turn-arr)"/>` +
  `<text class="edge-label" data-edge="browser" x="196" y="94">send · poll</text>` +
  `<path class="edge" data-edge="models" d="M635,102 L700,102" marker-end="url(#turn-arr)"/>` +
  `<text class="edge-label" data-edge="models" x="641" y="94">stream</text>` +
  `<path class="edge" data-edge="pds" d="M635,182 L700,182" marker-start="url(#turn-arr)" marker-end="url(#turn-arr)"/>` +
  `<text class="edge-label" data-edge="pds" x="641" y="174">records</text>` +
  `<path class="edge" data-edge="discord" d="M635,342 L700,342" marker-end="url(#turn-arr)"/>` +
  `<text class="edge-label" data-edge="discord" x="641" y="334">gateway</text>` +
  `<path class="edge" data-edge="runner" d="M355,526 L355,378" marker-end="url(#turn-arr)"/>` +
  `<text class="edge-label" data-edge="runner" x="362" y="470">runner connects out</text>` +
  box('browser', 20, 70, 170, 64, [['t', 'Your browser'], ['s', 'the chat page, or the CLI']]) +
  box('models', 700, 62, 180, 80, [['t', 'Model providers'], ['s', "Languid's keys, or your"], ['s', 'own connection']]) +
  box('pds', 700, 150, 180, 96, [['t', 'The PDS'], ['s', 'agent accounts and every'], ['s', 'record in their spaces'], ['f', 'languid-pds']]) +
  box('discord', 700, 310, 180, 64, [['t', 'Discord'], ['s', "your bots' servers"]]) +
  box('web', 265, 70, 180, 64, [['t', 'Web app and API'], ['f', 'server.ts · web.ts']]) +
  box('loop', 455, 70, 180, 64, [['t', 'Turn loop'], ['f', 'harness.ts']]) +
  box('runs', 265, 150, 180, 64, [['t', 'Runs, in memory'], ['s', 'events, partial replies']]) +
  box('stores', 455, 150, 180, 64, [['t', 'Agent stores'], ['f', 'store.ts · records cached']]) +
  box('statefile', 265, 230, 180, 64, [['t', 'state.json'], ['s', "on the service's disk"]]) +
  box('clock', 455, 230, 180, 64, [['t', 'Wakeup clock'], ['s', 'checks schedules every 30s']]) +
  box('hub', 265, 310, 180, 64, [['t', 'Runner hub'], ['f', 'hub.ts · call queues']]) +
  box('gateways', 455, 310, 180, 64, [['t', 'Discord bots'], ['f', 'discord/bots.ts']]) +
  `<text class="s" x="268" y="410">Rate limits, budgets and each agent's write lock</text>` +
  `<text class="s" x="268" y="426">live in this process too.</text>` +
  `<g data-node="runner"><rect x="265" y="522" width="180" height="46" rx="12"/><text class="t" x="279" y="550">Runner on your laptop</text></g>` +
  `<g data-node="runner"><rect x="455" y="522" width="180" height="46" rx="12"/><text class="t" x="469" y="550">Runner on a server</text></g>` +
  `</svg>`

const data = (v: unknown) => JSON.stringify(v).replaceAll('&', '&amp;').replaceAll("'", '&#39;')

/** The map, its styles, and what each step lights up, for the docs page. */
export const TURN_MAP_HTML =
  `<style>${STYLE}</style>` +
  `<figure class="turn-map" data-steps='${data(STEPS)}' data-loop='${data(LOOP)}'>${SVG}` +
  `<figcaption>Shaded areas are separate servers and computers. Arrowheads point the way each connection is opened.</figcaption></figure>`
