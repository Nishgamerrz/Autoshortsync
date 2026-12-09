import { hashPassword } from '../src/security.js';
// Read from stdin, never command-line arguments or source code.
let value = ''; for await (const chunk of process.stdin) value += chunk;
value = value.replace(/\r?\n$/, '');
if (value.length < 16) throw new Error('Use at least 16 characters');
console.log(`PASSWORD_HASH=${await hashPassword(value)}`);
