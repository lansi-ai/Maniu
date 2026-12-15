#!/bin/sh
# 安装或恢复本机 repomix 同步钩子。
#
# `.git/hooks/` 不受 Git 版本控制，重新克隆仓库会丢失钩子；本脚本把钩子全文写回，
# 供新检出恢复。默认先备份现有钩子再写入，`--restore` 用最近一次备份还原。
#
# 用法：
#   sh maniu/scripts/repomix-sync-hook-install.sh            # 备份并写入
#   sh maniu/scripts/repomix-sync-hook-install.sh --restore  # 还原最近一次备份
set -e

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
HOOK_DIR="$REPO_ROOT/.git/hooks"
SYNC_HOOK="$HOOK_DIR/repomix-sync.sh"
SPLIT_HOOK="$HOOK_DIR/repomix-split.mjs"
STAMP="$(date +%Y%m%d-%H%M%S)"

if [ ! -d "$HOOK_DIR" ]; then
  echo "[错误] 找不到 $HOOK_DIR" >&2
  exit 1
fi

if [ "$1" = "--restore" ]; then
  for target in "$SYNC_HOOK" "$SPLIT_HOOK"; do
    latest="$(ls -1t "$target".bak-* 2>/dev/null | head -n 1 || true)"
    if [ -z "$latest" ]; then
      echo "[跳过] 没有备份：$target"
      continue
    fi
    cp "$latest" "$target"
    echo "[还原] $latest -> $target"
  done
  exit 0
fi

for target in "$SYNC_HOOK" "$SPLIT_HOOK"; do
  if [ -f "$target" ]; then
    cp "$target" "$target.bak-$STAMP"
    echo "[备份] $target.bak-$STAMP"
  fi
done

cat > "$SYNC_HOOK" <<'HOOK_EOF'
#!/bin/sh
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
REPO_NAME="$(basename "$REPO_ROOT")"
SYNC_DIR="G:/我的云端硬盘/git-sync/${REPO_NAME}"
IGNORE="**/*.test.*,**/*.spec.*,**/__tests__/**,**/tests/**,**/*.svg,**/*.i18n.yaml,**/*.snap,**/*.log,**/locale-en.ts,**/archive/**,**/node_modules/**,**/dist/**,**/lib/**,**/.git/**"
# 慢牛双语文档的英文镜像：仓库保留，审查快照只收中文权威正文，避免同一文档收两份。
MIRROR_IGNORE="docs/PROJECT-RULES.md,docs/active-context.md,docs/prd-and-design.md,docs/desktop-release.md,maniu/docs/README.md,maniu/docs/ai/README.md,maniu/docs/architecture/README.md,maniu/docs/modules/README.md,maniu/docs/product/README.md,maniu/docs/roadmap/README.md,maniu/docs/work-items/README.md,maniu/docs/archive/README.md,maniu/docs/archive/audits/main-flow-design-review.md,maniu/archive/spec-dev-2026-11-03/README.md"
IGNORE="${IGNORE},${MIRROR_IGNORE}"
DOCS_INC="docs/PROJECT-RULES.zh.md,docs/active-context.zh.md,docs/prd-and-design.zh.md,package.json,pnpm-workspace.yaml,maniu/*.yml"
DESKTOP_INC="packages/maniu/desktop/src/**,packages/maniu/desktop/package.json"
KERNEL_INC="packages/maniu/kernel/src/**,packages/maniu/kernel/package.json"
CLIENT_INC="packages/maniu/client/src/**,packages/maniu/client/package.json"
MD_INC="maniu/*.md,docs/**/*.md"
MANIU_DOCS_INC="maniu/docs/**/*.md"
ARCHIVE_INC="maniu/docs/archive/**/*.md"
ARCHIVE_IGNORE="**/*.test.*,**/*.spec.*,**/__tests__/**,**/tests/**,**/*.svg,**/*.i18n.yaml,**/*.snap,**/*.log,**/locale-en.ts,**/node_modules/**,**/dist/**,**/lib/**,**/.git/**,${MIRROR_IGNORE}"
ALL_INC="${DOCS_INC},${DESKTOP_INC},${KERNEL_INC},${CLIENT_INC},${MD_INC},${MANIU_DOCS_INC}"

mkdir -p "$SYNC_DIR" 2>/dev/null || true
rm -f "$SYNC_DIR"/*.txt 2>/dev/null || true

(
  cd "$REPO_ROOT" || exit 1
  npx --yes repomix --compress --style markdown --include "$ALL_INC" --ignore "$IGNORE" --output "$SYNC_DIR/00-overview.txt" --quiet &
  P1=$!
  npx --yes repomix --style markdown --include "$DOCS_INC" --ignore "$IGNORE" --output "$SYNC_DIR/01-docs.txt" --quiet &
  P2=$!
  npx --yes repomix --style markdown --include "$DESKTOP_INC" --ignore "$IGNORE" --output "$SYNC_DIR/02-desktop.txt" --quiet &
  P3=$!
  npx --yes repomix --style markdown --include "$KERNEL_INC" --ignore "$IGNORE" --output "$SYNC_DIR/03-kernel.txt" --quiet &
  P4=$!
  npx --yes repomix --style markdown --include "$CLIENT_INC" --ignore "$IGNORE" --output "$SYNC_DIR/04-client.txt" --quiet &
  P5=$!
  npx --yes repomix --style markdown --include "$MD_INC" --ignore "$IGNORE" --output "$SYNC_DIR/05-md.txt" --quiet &
  P6=$!
  npx --yes repomix --style markdown --include "$MANIU_DOCS_INC" --ignore "$IGNORE" --output "$SYNC_DIR/06-maniu-docs.txt" --quiet &
  P7=$!
  npx --yes repomix --style markdown --include "$ARCHIVE_INC" --ignore "$ARCHIVE_IGNORE" --output "$SYNC_DIR/07-maniu-archive.txt" --quiet &
  P8=$!
  wait "$P1" && wait "$P2" && wait "$P3" && wait "$P4" && wait "$P5" && wait "$P6" && wait "$P7" && wait "$P8" && node "$REPO_ROOT/.git/hooks/repomix-split.mjs" "$SYNC_DIR" 153600
) || echo "[Sync] 打包失败，不影响本次推送"
exit 0
HOOK_EOF

cat > "$SPLIT_HOOK" <<'SPLIT_EOF'
/** Split repomix markdown .txt files over maxBytes on `## File:` (or newline) boundaries. */
import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]
const limit = Number(process.argv[3] ?? 150 * 1024)
if (!dir) process.exit(1)

function splitOversizedSection(section, maxBytes) {
  const lines = section.split('\n')
  const header = lines[0]?.startsWith('## File: ') ? lines[0] : ''
  const chunks = []
  let current = ''
  for (let i = 0; i < lines.length; i++) {
    const line = (i === 0 ? '' : '\n') + lines[i]
    if (current.length > 0 && Buffer.byteLength(current + line, 'utf8') > maxBytes) {
      chunks.push(current)
      current = header ? `${header} (continued)\n${lines[i]}` : lines[i]
    } else {
      current += line
    }
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

for (const name of readdirSync(dir).sort()) {
  if (!name.endsWith('.txt')) continue
  const full = join(dir, name)
  if (statSync(full).size <= limit) continue

  const text = readFileSync(full, 'utf8')
  const rawSections = text.split(/\n(?=## File: )/u)
  const units = []
  for (const section of rawSections) {
    if (Buffer.byteLength(section, 'utf8') <= limit) units.push(section)
    else units.push(...splitOversizedSection(section, limit))
  }

  const parts = []
  let buf = ''
  for (const unit of units) {
    const piece = buf.length === 0 ? unit : `\n${unit}`
    if (buf.length > 0 && Buffer.byteLength(buf + piece, 'utf8') > limit) {
      parts.push(buf)
      buf = unit
    } else {
      buf += piece
    }
  }
  if (buf.length > 0) parts.push(buf)

  const base = name.slice(0, -4)
  const width = parts.length >= 10 ? 2 : 1
  for (let i = 0; i < parts.length; i++) {
    const idx = String(i + 1).padStart(width, '0')
    writeFileSync(join(dir, `${base}-part${idx}.txt`), parts[i] + '\n', 'utf8')
  }
  unlinkSync(full)
}
SPLIT_EOF

chmod +x "$SYNC_HOOK" 2>/dev/null || true
echo "[完成] 已写入 $SYNC_HOOK 与 $SPLIT_HOOK"
echo "[提示] 还原：sh maniu/scripts/repomix-sync-hook-install.sh --restore"
