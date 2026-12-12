/**
 * Flags a small set of shell commands whose unbounded output is predictably large.
 * This is a text-only check; it never executes commands or inspects the filesystem.
 * @param {string} command Shell command text to inspect.
 * @returns {string | undefined} An actionable warning when the command is high risk.
 */
export function preflight(command) {
  if (typeof command !== 'string') return undefined;

  const text = command.trim();
  if (!text || /^(?:echo|printf|Write-Output)\b/i.test(text)) return undefined;

  // Only recognize standalone reads and the specific dump pipelines below.
  if (/[\r\n<>]/.test(text)) return undefined;
  const recursiveDump = /^(?:Get-ChildItem|gci|ls)\s+(?=[^|]*-Recurse\b)[^|]*\|\s*(?:Get-Content|gc|type)$/i.test(text)
    || /^find\s+[^|;&]*\s-exec\s+cat\s+\{\}\s+(?:\\;|\+)$/.test(text)
    || /^(?:rg|grep)\s+[^|;&]*\|\s*xargs\s+cat$/.test(text);
  if (recursiveDump) {
    return 'Recursive file dump may produce excessive output. List matching filenames or count matches first.';
  }
  if (/[|;&]/.test(text)) return undefined;

  const lineRead = /^(?:sed\s+-n\s+['"]?\d+(?:,\d+)?p['"]?|(?:head|tail)\s+(?:-n\s*)?-?\d+|(?:Get-Content|gc)\s+-(?:TotalCount|First|Tail)\s+\d+)\s+.+\.(?:min\.(?:js|css)|map|jsonl|ndjson)['"]?$/i;
  if (lineRead.test(text)) {
    return 'Even one record may be very wide. Select fields or explicitly bound the byte range of each line.';
  }

  // Require a direct, standalone reader invocation and a conspicuously bulky artifact suffix.
  const directRead = /^(?:cat|type|Get-Content|gc)\s+(?:--?[^\s]+\s+)*(?:"([^"]+)"|'([^']+)'|([^\s|;&]+))\s*$/i.exec(text);
  if (directRead) {
    const target = directRead[1] ?? directRead[2] ?? directRead[3];
    if (/(?:\.min\.(?:js|css)|\.map|\.jsonl|\.ndjson)$/i.test(target)) {
      return 'Reading this generated or line-oriented file in full may produce excessive output; inspect a bounded excerpt or query specific records.';
    }
  }

  const gitLog = /^git\s+log((?:\s.*)?)$/i.exec(text);
  if (gitLog) {
    const args = gitLog[1];
    if (/(?:^|\s)--output(?:=|\s)/.test(args)) return undefined;
    const hasCount = /(?:^|\s)(?:-\d+|-n\s*\d+|--max-count(?:=|\s+)\d+)\b/i.test(args);
    if (!hasCount) {
      return /(?:^|\s)--all\b/i.test(args)
        ? 'Unbounded git log across all refs may produce excessive output; add a commit limit such as -n 20.'
        : 'Unbounded git log may produce excessive output; add a commit limit such as -n 20.';
    }
  }

  return undefined;
}
