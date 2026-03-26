import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(__dirname, 'app-mcp');
const viteBin = path.join(appDir, 'node_modules', 'vite', 'bin', 'vite.js');
const port = process.env.PORT || '5173';

const child = spawn(process.execPath, [viteBin, '--host', '--port', port], {
  cwd: appDir,
  stdio: 'inherit',
  env: { ...process.env },
});

child.on('exit', (code) => process.exit(code ?? 0));
