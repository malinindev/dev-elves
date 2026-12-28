// Gives the next step of an agent the MCP servers that answer now (.shared/mcp.ts), waiting for a needed
// one that does not. `question`: what to ask a person about one that still does not. Where the workflow
// has no pause to ask in (`may_ask` is false), the run stops here instead, and a resume checks again.
// `answered`: what a person said to the question before; `not-asked` when there was none.
import { emit, input, refuse } from 'archon:script';
import { giveServers, goOnWithout } from '../mcp.ts';

const [answered, required] = [input('answered'), input('required_mcp')];
if (answered === 'without') goOnWithout(required);
const question = answered === 'not-asked' ? '' : await giveServers(required);
if (question && input('may_ask') !== 'true') refuse(`${question}\n\nOnce that is settled, \`archon workflow resume\` goes on from here.`);
else emit({ question });
