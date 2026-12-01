import path from 'node:path';
import { execFile } from 'node:child_process';

const required = ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SystemRoot'];
const allowed = [...required, 'WINDIR', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramFiles(x86)', 'PROGRAMDATA'];
const absolute = value => typeof value === 'string' && path.isAbsolute(value) && !/[\0\r\n]/.test(value);
const script = `[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $local=[Environment]::GetFolderPath('LocalApplicationData'); [ordered]@{ USERPROFILE=[Environment]::GetFolderPath('UserProfile'); LOCALAPPDATA=$local; APPDATA=[Environment]::GetFolderPath('ApplicationData'); SystemRoot=[Environment]::GetFolderPath('Windows'); WINDIR=[Environment]::GetFolderPath('Windows'); TEMP=[IO.Path]::Combine($local,'Temp'); TMP=[IO.Path]::Combine($local,'Temp'); ProgramFiles=[Environment]::GetFolderPath('ProgramFiles'); 'ProgramFiles(x86)'=[Environment]::GetFolderPath('ProgramFilesX86'); PROGRAMDATA=[Environment]::GetFolderPath('CommonApplicationData') } | ConvertTo-Json -Compress`;

export function applyWindowsFolders(target, folders) {
  if (!folders || required.some(name => !absolute(folders[name]))) throw new Error('Windows 기본 폴더 확인 실패');
  for (const name of allowed) if (folders[name] !== undefined && !absolute(folders[name])) throw new Error('Windows 기본 폴더 형식 오류');
  for (const name of allowed) if (folders[name] !== undefined) target[name] = folders[name];
  return target;
}

export async function ensureWindowsEnvironment({ env = process.env, query } = {}) {
  const identifyWindows = () => {
    // Orca filters OS out of worker environments. Derive it from the actual
    // Node platform, never from the folder response or the parent shell.
    if (process.platform === 'win32') env.OS = 'Windows_NT';
  };
  if (required.every(name => absolute(env[name]))) {
    identifyWindows();
    return;
  }
  const windows = absolute(env.SystemRoot) ? env.SystemRoot : 'C:\\Windows';
  const queryFolders = query ?? (() => new Promise((resolve, reject) => {
    execFile(path.join(windows,'System32','WindowsPowerShell','v1.0','powershell.exe'), ['-NoLogo','-NoProfile','-NonInteractive','-Command',script], {
      shell:false, windowsHide:true, timeout:15000, maxBuffer:16384,
      env:{SystemRoot:windows,WINDIR:windows,PATH:[path.join(windows,'System32'),windows].join(path.delimiter)}
    }, (error, stdout) => {
      if (error) { reject(new Error('Windows 기본 폴더 조회 실패')); return; }
      try { resolve(JSON.parse(stdout.replace(/^\uFEFF/,''))); }
      catch { reject(new Error('Windows 기본 폴더 응답 오류')); }
    });
  }));
  applyWindowsFolders(env, await queryFolders());
  identifyWindows();
}
