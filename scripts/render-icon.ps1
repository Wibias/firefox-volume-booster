$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

function Save-Icon([int]$size, [string]$path) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $s = $size / 96.0
  $bg = New-Object System.Drawing.Drawing2D.GraphicsPath
  $radius = 20 * $s
  $d = $radius * 2
  $bg.AddArc(0, 0, $d, $d, 180, 90)
  $bg.AddArc($size - $d, 0, $d, $d, 270, 90)
  $bg.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
  $bg.AddArc(0, $size - $d, $d, $d, 90, 90)
  $bg.CloseFigure()
  $bgBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 27, 26, 34))
  $g.FillPath($bgBrush, $bg)

  $white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
  $pts = @(
    (New-Object System.Drawing.PointF (22 * $s), (36 * $s)),
    (New-Object System.Drawing.PointF (36 * $s), (36 * $s)),
    (New-Object System.Drawing.PointF (54 * $s), (22 * $s)),
    (New-Object System.Drawing.PointF (54 * $s), (74 * $s)),
    (New-Object System.Drawing.PointF (36 * $s), (60 * $s)),
    (New-Object System.Drawing.PointF (22 * $s), (60 * $s))
  )
  $g.FillPolygon($white, $pts)

  $pen1 = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 165, 180, 252), [Math]::Max(2, 6 * $s))
  $pen1.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen1.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g.DrawArc($pen1, 50 * $s, 28 * $s, 24 * $s, 40 * $s, -50, 100)

  $pen2 = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 129, 140, 248), [Math]::Max(2, 6 * $s))
  $pen2.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen2.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g.DrawArc($pen2, 58 * $s, 16 * $s, 32 * $s, 64 * $s, -55, 110)

  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose()
  $bmp.Dispose()
  $bgBrush.Dispose()
  $white.Dispose()
  $pen1.Dispose()
  $pen2.Dispose()
  $bg.Dispose()
}

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Save-Icon 48 (Join-Path $root "icons\icon-48.png")
Save-Icon 96 (Join-Path $root "icons\icon-96.png")
Write-Host "Wrote icon-48.png and icon-96.png"
