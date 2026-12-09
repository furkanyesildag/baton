# Record the README demo GIF with https://github.com/charmbracelet/vhs
#   vhs docs/demo.tape
# Needs claude, codex and agy installed and signed in, run inside a real repo.
Output docs/demo.gif
Set FontSize 15
Set Width 1200
Set Height 720
Set Theme "Catppuccin Mocha"
Type "headagent agents" Enter
Sleep 2s
Type `headagent relay "Add a /health endpoint with a test" --chain claude:plan,codex:implement,antigravity:review` Enter
Wait@10m /Result:/
Sleep 4s
Type "headagent log --limit 6" Enter
Sleep 4s
