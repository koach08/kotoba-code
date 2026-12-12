import { defineAgent } from 'eve';
import { openai } from 'eve/models/openai';

// Optional experimental eve runtime. The published CLI uses src/cli.mjs.
// A direct provider instance avoids an implicit AI Gateway route.
export default defineAgent({ model: openai('gpt-6-luna-fast') });
