import { spawnSync } from "node:child_process";
import { join } from "node:path";

const detector = join(import.meta.dir, "..", "..", "..", "scripts", "block_gh_pr_merge.py");

export default function (pi: any): void {
	pi.on("tool_call", async (event: any) => {
		if (event.toolName !== "bash") return;
		const run = spawnSync("python3", [detector], {
			input: JSON.stringify({ tool_input: { command: String(event.input?.command ?? "") } }),
			encoding: "utf8",
		});
		if (run.status !== 0) return { block: true, reason: `land-gate: the detector failed: ${run.stderr}` };
		if (!run.stdout) return;
		return { block: true, reason: JSON.parse(run.stdout).hookSpecificOutput.permissionDecisionReason };
	});
}
