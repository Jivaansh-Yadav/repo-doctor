/**
 * The infrastructure pack: the manifests and the cloud definitions that decide what a container may
 * touch and who may reach it.
 *
 * These files are declarative and short, so the rules read them whole and report the line that
 * grants the thing — a `privileged: true`, a `hostPath:` mount, a security group open to the world on
 * port 22. Terraform's single-line resource syntax and its multi-line block syntax are both handled
 * by looking at the neighbourhood of the line that carries the permission.
 */

import type { DraftFinding, Rule, RuleContext, Severity } from "@repo-doctor/core";
import { isIgnored } from "@repo-doctor/core";
import { extensionOf, isTest, isProse } from "../files.js";

interface ScannedFile {
  path: string;
  added: Set<number>;
  lines: string[];
}

const KINDS = /^(?:Pod|Deployment|StatefulSet|DaemonSet|Job|CronJob|ReplicaSet|ReplicationController)$/;

function isKubernetesFile(path: string): boolean {
  if (extensionOf(path) !== ".yaml" && extensionOf(path) !== ".yml") return false;
  if (isTest(path) || isProse(path)) return false;
  return !/(^|\/)(?:docker-)?compose[^/]*\.ya?ml$/.test(path);
}

function isTerraformFile(path: string): boolean {
  return extensionOf(path) === ".tf" && !isTest(path);
}

async function readFiles(ctx: RuleContext, keep: (path: string) => boolean): Promise<ScannedFile[]> {
  const files: ScannedFile[] = [];
  for (const info of await ctx.view.files()) {
    if (!keep(info.path)) continue;
    if (isIgnored(info.path, ctx.config.ignore.paths)) continue;
    const text = await ctx.view.read(info.path);
    if (text === null) continue;
    const added = await ctx.view.added(info.path);
    files.push({
      path: info.path,
      added: new Set(added.map((line) => line.line)),
      lines: text.split(/\r?\n/),
    });
  }
  return files;
}

function looksLikeKubernetes(file: ScannedFile): boolean {
  const text = file.lines.join("\n");
  if (!/^\s*apiVersion\s*:/m.test(text)) return false;
  const kind = /^\s*kind\s*:\s*["']?([A-Za-z]+)/m.exec(text)?.[1];
  return kind !== undefined && KINDS.test(kind);
}

function finding(
  file: string,
  line: number,
  spec: { id: string; slug: string; title: string; severity: Severity; fix: string },
  why: string,
): DraftFinding {
  return {
    ruleId: spec.id,
    legacyId: spec.slug,
    category: "containers",
    severity: spec.severity,
    confidence: "high",
    file,
    line,
    title: spec.title,
    why,
    fixHint: spec.fix,
  };
}

const PRIVILEGED: {
  id: string;
  slug: string;
  title: string;
  severity: Severity;
  catches: string;
  fix: string;
  why: string;
} = {
  id: "IAC-001",
  slug: "iac/privileged-container",
  title: "Container runs privileged",
  severity: "critical",
  catches: "`privileged: true` in a Kubernetes pod spec",
  fix: "Drop the flag and grant the one capability the workload needs with `capabilities.add` (for example `NET_ADMIN`)",
  why: "A privileged container has every capability and the host's devices, so escaping it is a configuration step rather than an exploit.",
};

const HOST_PATH: typeof PRIVILEGED = {
  id: "IAC-002",
  slug: "iac/host-path-mount",
  title: "Host directory mounted into the container",
  severity: "high",
  catches: "A `hostPath` volume whose path is not empty",
  fix: "Mount a `configMap`, a `secret` or a `persistentVolumeClaim` instead; if the node's filesystem is genuinely needed, mount one file read-only",
  why: "A hostPath mount exposes the node's filesystem to the pod, which is the first step of every container escape: the kubelet's credentials live on that disk.",
};

const HOST_NAMESPACE: typeof PRIVILEGED = {
  id: "IAC-003",
  slug: "iac/host-namespace",
  title: "Pod shares a host namespace",
  severity: "high",
  catches: "`hostNetwork`, `hostPID` or `hostIPC` set to true",
  fix: "Remove the flag; reach the node's services through a Service or a NetworkPolicy rather than the host's namespace",
  why: "Sharing the host network or process namespace lets the pod see and reach everything on the node, including the kubelet and the other tenants' processes.",
};

const NO_NON_ROOT: typeof PRIVILEGED = {
  id: "IAC-004",
  slug: "iac/no-run-as-non-root",
  title: "Pod may run as root",
  severity: "medium",
  catches: "A workload spec with no `runAsNonRoot: true` anywhere",
  fix: "Set `securityContext.runAsNonRoot: true` (and `runAsUser: 1000`) at pod level, and `allowPrivilegeEscalation: false` on the container",
  why: "Without the flag the container's user is whatever the image says, and an image that defaults to root turns a file-write bug into a host compromise.",
};

const OPEN_INGRESS: typeof PRIVILEGED = {
  id: "IAC-005",
  slug: "iac/open-ingress",
  title: "Security group open to the internet on an administrative port",
  severity: "high",
  catches: "An ingress rule with `0.0.0.0/0` on a database or administration port",
  fix: "Restrict the CIDR to the network that needs the port, or put the service behind a bastion or a VPN",
  why: "A database or SSH port reachable from every address on the internet is scanned within minutes of being created, and the credential is the only thing left in the way.",
};

const PUBLIC_ACL: typeof PRIVILEGED = {
  id: "IAC-006",
  slug: "iac/public-bucket-acl",
  title: "Storage made public by its ACL",
  severity: "high",
  catches: 'A bucket ACL of `public-read` or `public-read-write`',
  fix: "Remove the ACL, keep the bucket private, and serve files through signed URLs or a CDN with an origin access identity",
  why: "A public ACL publishes every object the bucket holds, including the ones written later, and `public-read-write` lets anyone overwrite them.",
};

const HARDCODED_CREDENTIAL: typeof PRIVILEGED = {
  id: "IAC-007",
  slug: "iac/hardcoded-credential",
  title: "Cloud credential written into the definition",
  severity: "critical",
  catches: "An access key, secret key or password assigned as a literal in a Terraform file",
  fix: "Read the value from a variable marked `sensitive` and supplied by the environment or a secret manager",
  why: "The file is the infrastructure's source of truth, so the credential is in version control, in every clone, and in the state file the next apply writes.",
};

const SENSITIVE_PORTS = new Set(["21", "22", "23", "3306", "3389", "5432", "5433", "6379", "9200", "27017", "11211"]);
const PORT_AFTER = /(?:from_port|port)\s*=\s*(\d+)/;
const OPEN_CIDR = /0\.0\.0\.0\/0/;

function kubernetesFindings(file: ScannedFile): DraftFinding[] {
  const findings: DraftFinding[] = [];

  file.lines.forEach((text, index) => {
    const line = index + 1;
    if (!file.added.has(line)) return;
    const bare = text.trim();

    if (/^privileged\s*:\s*true$/.test(bare)) {
      findings.push(finding(file.path, line, PRIVILEGED, PRIVILEGED.why));
      return;
    }
    // The `hostPath:` key names the mount; its path is on the next line in block form.
    if (/^hostPath\s*:/.test(bare)) {
      findings.push(finding(file.path, line, HOST_PATH, HOST_PATH.why));
      return;
    }
    if (/^host(?:Network|PID|IPC)\s*:\s*true$/.test(bare)) {
      findings.push(finding(file.path, line, HOST_NAMESPACE, HOST_NAMESPACE.why));
    }
  });

  if (!/runAsNonRoot\s*:\s*true/.test(file.lines.join("\n"))) {
    const index = file.lines.findIndex((text) => /^\s*containers\s*:/.test(text));
    if (index !== -1 && file.added.has(index + 1)) {
      findings.push(
        finding(file.path, index + 1, NO_NON_ROOT, "No `runAsNonRoot: true` appears in this workload, so the container runs as the image's user."),
      );
    }
  }

  return findings;
}

function terraformFindings(file: ScannedFile): DraftFinding[] {
  const findings: DraftFinding[] = [];

  file.lines.forEach((text, index) => {
    const line = index + 1;
    const bare = text.trim();

    if (OPEN_CIDR.test(bare)) {
      const window = file.lines.slice(Math.max(0, index - 8), index + 1).join("\n");
      const port = PORT_AFTER.exec(window)?.[1];
      if (port !== undefined && SENSITIVE_PORTS.has(port) && file.added.has(line)) {
        findings.push(
          finding(file.path, line, OPEN_INGRESS, `Port ${port} accepts connections from every address on the internet.`),
        );
      }
      return;
    }

    if (/^acl\s*=\s*"(?:public-read|public-read-write)"/.test(bare) && file.added.has(line)) {
      findings.push(finding(file.path, line, PUBLIC_ACL, PUBLIC_ACL.why));
      return;
    }

    const credential = /^([A-Za-z_]*(?:access_key|secret_key|password|token))\s*=\s*"([^"]{8,})"/.exec(bare);
    if (credential !== null && file.added.has(line)) {
      const value = credential[2] ?? "";
      if (!/^(?:\$\{|var\.|data\.|local\.|env\.)/.test(value)) {
        findings.push(
          finding(file.path, line, HARDCODED_CREDENTIAL, `${credential[1]} is a literal in the file, so it is committed with the infrastructure.`),
        );
      }
    }
  });

  return findings;
}

function iacRule(spec: typeof PRIVILEGED, kind: "kubernetes" | "terraform"): Rule {
  return {
    id: spec.id,
    slug: spec.slug,
    title: spec.title,
    category: "containers",
    severity: spec.severity,
    confidence: "high",
    passes: ["commit", "pr", "scheduled", "manual", "local"],
    scope: "added-lines",
    cost: "fast",
    needs: [],
    tier: 2,
    docs: { catches: spec.catches, fix: spec.fix },
    async detect(ctx) {
      const findings: DraftFinding[] = [];
      if (kind === "kubernetes") {
        for (const file of await readFiles(ctx, isKubernetesFile)) {
          if (!looksLikeKubernetes(file)) continue;
          findings.push(...kubernetesFindings(file).filter((entry) => entry.ruleId === spec.id));
        }
      } else {
        for (const file of await readFiles(ctx, isTerraformFile)) {
          findings.push(...terraformFindings(file).filter((entry) => entry.ruleId === spec.id));
        }
      }
      return findings;
    },
  };
}

export const IAC_RULES: readonly Rule[] = [
  iacRule(PRIVILEGED, "kubernetes"),
  iacRule(HOST_PATH, "kubernetes"),
  iacRule(HOST_NAMESPACE, "kubernetes"),
  iacRule(NO_NON_ROOT, "kubernetes"),
  iacRule(OPEN_INGRESS, "terraform"),
  iacRule(PUBLIC_ACL, "terraform"),
  iacRule(HARDCODED_CREDENTIAL, "terraform"),
];
