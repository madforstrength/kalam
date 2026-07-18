# Generates Kalam's extension icons: ink rounded square + saffron waveform,
# matching the popup identity. Draws at 128px, scales down for smaller sizes.
Add-Type -AssemblyName System.Drawing

$outDir = Join-Path $PSScriptRoot "..\src\icons"
New-Item -ItemType Directory -Force $outDir | Out-Null

function New-RoundedRect([System.Drawing.RectangleF]$rect, [float]$radius) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $radius * 2
  $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
  $path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
  $path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
  $path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

$size = 128
$bmp = New-Object System.Drawing.Bitmap($size, $size)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

$ink = [System.Drawing.Color]::FromArgb(255, 28, 42, 63)      # #1C2A3F
$saffron = [System.Drawing.Color]::FromArgb(255, 224, 158, 58) # brighter saffron for small sizes

# Background
$bgRect = New-Object System.Drawing.RectangleF(0, 0, $size, $size)
$bgPath = New-RoundedRect $bgRect 28
$bgBrush = New-Object System.Drawing.SolidBrush($ink)
$g.FillPath($bgBrush, $bgPath)

# Waveform bars (heights out of 128, centered vertically)
$heights = @(34, 58, 86, 46, 34)
$barW = 10.0
$gap = 8.0
$totalW = $heights.Count * $barW + ($heights.Count - 1) * $gap
$x = (128 - $totalW) / 2
$brush = New-Object System.Drawing.SolidBrush($saffron)
foreach ($h in $heights) {
  $y = (128 - $h) / 2
  $barRect = New-Object System.Drawing.RectangleF($x, $y, $barW, $h)
  $barPath = New-RoundedRect $barRect ($barW / 2)
  $g.FillPath($brush, $barPath)
  $x += $barW + $gap
}
$g.Dispose()

foreach ($s in 128, 48, 32, 16) {
  $scaled = New-Object System.Drawing.Bitmap($s, $s)
  $sg = [System.Drawing.Graphics]::FromImage($scaled)
  $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $sg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $sg.DrawImage($bmp, 0, 0, $s, $s)
  $sg.Dispose()
  $scaled.Save((Join-Path $outDir "icon$s.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $scaled.Dispose()
  Write-Host "icon$s.png"
}
$bmp.Dispose()
