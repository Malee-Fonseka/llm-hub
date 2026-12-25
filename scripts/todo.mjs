// Placeholder for root commands whose roadmap task has not been done yet.
// Exits 1 so a placeholder (for example `pnpm run deploy`) can never look like it succeeded.
const [task = "?", command = "this command"] = process.argv.slice(2);
console.error(`${command}: not implemented yet (see docs/ROADMAP.md task ${task})`);
process.exit(1);
