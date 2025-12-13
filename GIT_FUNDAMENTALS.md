# Git Fundamentals - Quick Reference

## 🚀 Basic Commands

### Setting Up
```bash
git init                    # Initialize new repository
git clone <url>            # Download repository from GitHub
git remote add origin <url> # Connect to GitHub repository
```

### Daily Workflow
```bash
git status                 # Check what files changed
git add .                  # Stage all changes
git add <file>             # Stage specific file
git commit -m "message"    # Save changes with description
git push origin main       # Upload to GitHub
git pull origin main       # Download latest from GitHub
```

### Checking History
```bash
git log                    # See commit history
git diff                   # See what changed
git branch                 # List branches
```

## 📡 Remote Operations

| Command | What it does | When to use |
|---------|-------------|-------------|
| `git fetch` | Download info only | Check updates without merging |
| `git pull` | Download + merge | Get latest changes before work |
| `git push` | Upload changes | Share your work with others |

## 🔄 Typical Workflow

1. **Start work:** `git pull origin main`
2. **Make changes:** Edit your files
3. **Save locally:** `git add . && git commit -m "description"`
4. **Upload:** `git push origin main`

## 🚨 Common Issues

**Repository not found?**
```bash
git remote -v              # Check repository URL
git remote set-url origin <correct-url>
```

**Merge conflicts?**
```bash
git status                 # See conflicted files
# Edit files to resolve conflicts
git add .
git commit -m "resolve conflicts"
```

**Forgot to pull first?**
```bash
git pull origin main --allow-unrelated-histories
```

## 🔒 Security Notes

- `.gitignore` protects sensitive files
- Never commit `.env` files or `keys/` folder
- `node_modules/` should always be ignored
- Keep your repository private for trading bots

## 📝 Commit Message Best Practices

- Use present tense: "Add feature" not "Added feature"
- Be descriptive but brief
- Examples:
  - "Fix arbitrage calculation bug"
  - "Add new pool discovery method"
  - "Update trading strategy parameters"

---
*Remember: Commit often, push regularly, pull before starting work!*
