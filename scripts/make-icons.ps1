# Regenerates every app and tray icon (Windows): powershell -File scripts/make-icons.ps1
param([string]$root = (Split-Path $PSScriptRoot -Parent))
Add-Type -AssemblyName System.Drawing
function RR($g,$brush,$x,$y,$w,$h,$r){ $p=New-Object System.Drawing.Drawing2D.GraphicsPath; $d=2*$r
 $p.AddArc($x,$y,$d,$d,180,90);$p.AddArc($x+$w-$d,$y,$d,$d,270,90);$p.AddArc($x+$w-$d,$y+$h-$d,$d,$d,0,90);$p.AddArc($x,$y+$h-$d,$d,$d,90,90);$p.CloseFigure();$g.FillPath($brush,$p);$p.Dispose() }
# Mark on a 100x100 grid: four viewfinder corners around a record dot.
function Mark($g,$s,$ink,$dot){
 $pen=New-Object System.Drawing.Pen($ink,[single](8*$s)); $pen.StartCap='Round'; $pen.EndCap='Round'; $pen.LineJoin='Round'
 foreach($c in @(@(24,24,1,1),@(76,24,-1,1),@(76,76,-1,-1),@(24,76,1,-1))){ $x=$c[0];$y=$c[1];$dx=$c[2];$dy=$c[3]
  $p=New-Object System.Drawing.Drawing2D.GraphicsPath
  $p.AddLine([single]($x*$s),[single](($y+16*$dy)*$s),[single]($x*$s),[single](($y+7*$dy)*$s))
  $p.AddBezier([single]($x*$s),[single](($y+7*$dy)*$s),[single]($x*$s),[single](($y+2*$dy)*$s),[single](($x+2*$dx)*$s),[single]($y*$s),[single](($x+7*$dx)*$s),[single]($y*$s))
  $p.AddLine([single](($x+7*$dx)*$s),[single]($y*$s),[single](($x+16*$dx)*$s),[single]($y*$s))
  $g.DrawPath($pen,$p); $p.Dispose() }
 $g.FillEllipse($dot,[single](37*$s),[single](37*$s),[single](26*$s),[single](26*$s)); $pen.Dispose() }
function New-Canvas($w,$h){ $b=New-Object System.Drawing.Bitmap($w,$h,[System.Drawing.Imaging.PixelFormat]::Format32bppArgb); $g=[System.Drawing.Graphics]::FromImage($b); $g.SmoothingMode='AntiAlias'; $g.TextRenderingHint='AntiAlias'; return @($b,$g) }
function Png($b){ $m=New-Object System.IO.MemoryStream; $b.Save($m,[System.Drawing.Imaging.ImageFormat]::Png); return ,$m.ToArray() }
function Solid($r,$gr,$bl){ New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255,$r,$gr,$bl)) }
$ink=Solid 16 19 29; $lime=Solid 200 245 66; $coral=Solid 255 106 85; $white=[System.Drawing.Brushes]::White; $dark=Solid 30 30 34
function AppIcon($n){ $b,$g=New-Canvas $n $n; $s=$n/100.0; RR $g $ink (4*$s) (4*$s) (92*$s) (92*$s) (22*$s); Mark $g $s $lime $coral; $g.Dispose(); return $b }
(AppIcon 512).Save("$root\src\assets\app-icon.png")
(AppIcon 512).Save("$root\build\icons\framewright.png")
# ICO with PNG entries
$sizes=16,24,32,48,64,128,256; $data=@(); foreach($n in $sizes){ $data+=,(Png (AppIcon $n)) }
$fs=[IO.File]::Create("$root\build\icons\framewright.ico"); $w=New-Object IO.BinaryWriter($fs)
$w.Write([uint16]0);$w.Write([uint16]1);$w.Write([uint16]$sizes.Count); $off=6+16*$sizes.Count
for($i=0;$i -lt $sizes.Count;$i++){ $n=$sizes[$i]; $w.Write([byte]($n%256));$w.Write([byte]($n%256));$w.Write([byte]0);$w.Write([byte]0);$w.Write([uint16]1);$w.Write([uint16]32);$w.Write([uint32]$data[$i].Length);$w.Write([uint32]$off);$off+=$data[$i].Length }
foreach($d in $data){$w.Write($d)}; $w.Close()
# ICNS with PNG entries
function BE([uint32]$v){ $x=[BitConverter]::GetBytes($v); [Array]::Reverse($x); return ,$x }
$m=New-Object IO.MemoryStream
foreach($e in @(@('icp4',16),@('icp5',32),@('ic07',128),@('ic08',256),@('ic09',512),@('ic10',1024))){ $d=Png (AppIcon $e[1]); $m.Write([Text.Encoding]::ASCII.GetBytes($e[0]),0,4); $m.Write((BE ($d.Length+8)),0,4); $m.Write($d,0,$d.Length) }
$body=$m.ToArray(); $o=[IO.File]::Create("$root\build\icons\framewright.icns"); $o.Write([Text.Encoding]::ASCII.GetBytes('icns'),0,4); $o.Write((BE ($body.Length+8)),0,4); $o.Write($body,0,$body.Length); $o.Close()
# Tray glyphs, square: "-dark" is white (for dark themes), "-light" is dark.
foreach($t in @(@('dark',$white),@('light',$dark))){ $b,$g=New-Canvas 64 64; $g.TranslateTransform(-16,-16); Mark $g 0.96 $t[1] $t[1]; $g.Dispose(); $b.Save("$root\src\assets\tray-icon-$($t[0]).png") }
