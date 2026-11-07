# Prints the SHA256 of every installer in installer/, for the release notes and the README.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Get-ChildItem (Join-Path $here "..\installer") -Filter *.exe | ForEach-Object {
  $h = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
  "{0}  {1}  {2:N0} bytes" -f $h, $_.Name, $_.Length
}
