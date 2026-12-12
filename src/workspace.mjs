import { realpath, lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const BLOCKED = /^(?:\.git|node_modules|\.ssh|\.aws|\.config|\.codex|\.claude|\.eve|\.venv|venv|\.env(?:\..*)?|\.npmrc|\.pypirc|id_rsa|id_ed25519|credentials(?:\..*)?|token(?:s)?(?:\..*)?|secrets?(?:\..*)?|.*\.(?:pem|key|p12|pfx))$/i;
export const clean = value => String(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const properties = {
  list_files: { path: { type: 'string', description: 'プロジェクト内の相対ディレクトリ。例: .' } },
  read_file: { path: { type: 'string' } },
  write_file: { path: { type: 'string' }, content: { type: 'string' } },
  replace_text: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
  run_command: { command: { type: 'string' } },
};
const descriptions = {
  list_files: 'ファイル一覧を取得。機密ファイル・依存ディレクトリは除外。',
  read_file: 'UTF-8テキストを読む。機密ファイルは読めない。',
  write_file: '確認後にUTF-8ファイルを作成・上書き。親ディレクトリは既存であること。',
  replace_text: '一意な文字列を確認後に置換。変更前の内容が一致しなければ失敗。',
  run_command: '確認後にプロジェクトをcwdとしてシェルコマンドを実行。OSサンドボックスではない。',
};
export function toolDefinitions(allowShell = false) {
  return Object.entries(properties).filter(([name]) => allowShell || name !== 'run_command').map(([name, props]) => ({ type: 'function', function: { name, description: descriptions[name], parameters: { type: 'object', properties: props, required: Object.keys(props), additionalProperties: false } } }));
}

export class Workspace {
  static async open(root, approve, allowShell = false) {
    const real = await realpath(root);
    if (!(await lstat(real)).isDirectory()) throw new Error('作業先はディレクトリを指定してください。');
    return new Workspace(real, approve, allowShell);
  }
  constructor(root, approve, allowShell) { this.root = root; this.approve = approve; this.allowShell = allowShell; }
  async resolve(relative, create = false) {
    if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.includes('\0')) throw new Error('プロジェクト内の相対パスが必要です。');
    const parts = relative.split(/[\\/]/);
    if (parts.some(p => p === '..' || BLOCKED.test(p))) throw new Error('機密ファイルまたはプロジェクト外へのアクセスは禁止しています。');
    const target = path.resolve(this.root, relative);
    if (target !== this.root && !target.startsWith(this.root + path.sep)) throw new Error('プロジェクト外です。');
    let cursor = this.root;
    const segments = path.relative(this.root, target).split(path.sep).filter(Boolean);
    for (let i = 0; i < segments.length; i++) {
      cursor = path.join(cursor, segments[i]);
      try { const stat = await lstat(cursor); if (stat.isSymbolicLink()) throw new Error('シンボリックリンクは扱いません。'); }
      catch (e) { if (!(create && i === segments.length - 1 && e.code === 'ENOENT')) throw e; }
    }
    return target;
  }
  async text(relative) {
    const file = await this.resolve(relative);
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > 128_000 || stat.nlink > 1) throw new Error('通常の128KB以下の単独ファイルのみ扱えます。');
    const data = await readFile(file);
    if (data.includes(0)) throw new Error('バイナリファイルは扱えません。');
    return data.toString('utf8');
  }
  async execute(name, args) {
    if (!Object.hasOwn(properties, name)) throw new Error('未対応のツールです。');
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(properties[name]).some(k => typeof args[k] !== 'string') || Object.keys(args).some(k => !Object.hasOwn(properties[name], k))) throw new Error('ツール引数が不正です。');
    if (name === 'list_files') {
      const directory = await this.resolve(args.path);
      return (await readdir(directory, { withFileTypes: true })).filter(e => !e.isSymbolicLink() && !BLOCKED.test(e.name)).slice(0, 300).map(e => e.name + (e.isDirectory() ? '/' : '')).join('\n');
    }
    if (name === 'read_file') return this.text(args.path);
    if (name === 'run_command') {
      if (!this.allowShell) throw new Error('コマンド実行は --allow-shell を明示したときだけ利用できます。');
      if (!args.command.trim() || args.command.length > 4000) throw new Error('コマンドが空、または長すぎます。');
      if (!await this.approve(`シェル実行（PC全体にアクセス可能）\ncwd: ${this.root}\n${clean(args.command)}`)) return 'ユーザーが拒否しました。実行していません。';
      return this.command(args.command);
    }
    const target = await this.resolve(args.path, name === 'write_file');
    let before = null;
    try { before = await this.text(args.path); } catch (e) { if (!(name === 'write_file' && e.code === 'ENOENT')) throw e; }
    let after = args.content;
    if (name === 'replace_text') {
      if (!args.old_text || before.split(args.old_text).length !== 2) throw new Error('old_textはファイル内で一意に一致する必要があります。');
      after = before.replace(args.old_text, () => args.new_text);
    }
    if (Buffer.byteLength(after) > 128_000) throw new Error('変更後のファイルは128KB以下にしてください。');
    const preview = `ファイル変更: ${args.path}\n--- 変更前 ---\n${before ?? '(新規)'}\n+++ 変更後 +++\n${after}`;
    if (!await this.approve(clean(preview))) return 'ユーザーが拒否しました。変更していません。';
    await this.resolve(args.path, before === null);
    let current = null;
    try { current = await this.text(args.path); } catch (e) { if (!(before === null && e.code === 'ENOENT')) throw e; }
    if (current !== before) throw new Error('確認中にファイルが変わりました。もう一度読み直してください。');
    await writeFile(target, after, { flag: before === null ? 'wx' : 'w' });
    return `${args.path} を保存しました。`;
  }
  command(command) {
    return new Promise(resolve => {
      const env = Object.fromEntries(['PATH', 'HOME', 'USER', 'TMPDIR', 'SystemRoot', 'COMSPEC', 'PATHEXT', 'LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
      const child = spawn(command, { cwd: this.root, shell: true, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      let output = '', stopped = false;
      const stop = () => { stopped = true; try { process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL'); } catch {} };
      const timer = setTimeout(stop, 30_000);
      const collect = data => { if (output.length < 32_000) output += data.toString().slice(0, 32_000 - output.length); else stop(); };
      child.stdout.on('data', collect); child.stderr.on('data', collect);
      child.on('error', () => { clearTimeout(timer); resolve('コマンドを起動できませんでした。'); });
      child.on('close', code => { clearTimeout(timer); resolve(`exit=${code}${stopped ? ' (制限により停止)' : ''}\n${clean(output)}`); });
    });
  }
}
