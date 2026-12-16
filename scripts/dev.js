import { startServer } from '../server/index.js';
import { startDemoServer } from './demo-server.js';

const port = Number(process.env.PORT || 52820);
const demoPort = Number(process.env.DEMO_PORT || 2222);

startServer({ port });
startDemoServer({ port: demoPort, quiet: true });
console.log(`[dev] app: http://127.0.0.1:${port}  demo ssh: 127.0.0.1:${demoPort} (demo/demo)`);
