import { spawn } from 'node:child_process';
import readline from 'node:readline';
import type { OcrWord } from './private-text';

/**
 * Reads image paths from stdin and answers each with one line of base64 JSON, using the text
 * recognition built into Windows: nothing is downloaded and nothing leaves the computer.
 * No double quotes in here, so it can be passed as one argument.
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1' })[0]
function Wait-Operation($operation, $type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); $task.Wait(); $task.Result }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) { [Console]::Error.WriteLine('Windows has no text recognition for your language.'); exit 3 }
while ($null -ne ($path = [Console]::In.ReadLine())) {
  $file = Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
  $stream = Wait-Operation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result = Wait-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines = @($result.Lines | ForEach-Object { ,@($_.Words | ForEach-Object { $r = $_.BoundingRect; ,@($_.Text, [int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height) }) })
  $json = ConvertTo-Json -InputObject @{ width = $bitmap.PixelWidth; height = $bitmap.PixelHeight; lines = $lines } -Depth 6 -Compress
  $bitmap.Dispose(); $stream.Dispose()
  [Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
}
`;

export interface OcrResult {
  width: number;
  height: number;
  lines: OcrWord[][];
}

/** One recogniser for many images; `close` it when done. */
export function openWindowsOcr() {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
    { windowsHide: true },
  );
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  // Writing to a recogniser that died is reported by its missing answer.
  child.stdin.on('error', (): void => undefined);
  const failed = new Promise<never>((_resolve, reject) => {
    child.on('error', reject);
    child.on('close', () =>
      reject(new Error(stderr.trim().slice(0, 300) || 'Text recognition stopped')),
    );
  });
  failed.catch((): void => undefined);
  const answers = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();

  return {
    async read(imagePath: string): Promise<OcrResult> {
      child.stdin.write(`${imagePath}\n`);
      const answer = await Promise.race([answers.next(), failed]);
      if (answer.done) {
        return failed;
      }
      return JSON.parse(Buffer.from(answer.value, 'base64').toString('utf8')) as OcrResult;
    },
    close() {
      child.kill();
    },
  };
}
