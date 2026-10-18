// Run in a separate process: prints a job record the way another bridge instance would read it.
import { JobStore } from '../../src/jobs.js';

const [dir, id] = process.argv.slice(2);
const job = new JobStore(dir!).get(id!);
process.stdout.write(JSON.stringify(job ?? null));
