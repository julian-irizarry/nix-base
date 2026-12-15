-- Multicursor on Neovim 0.13's built-in cursors (:h multicursor), with a
-- VSCode / vim-visual-multi style layer on top. Cursors are extmarks in the
-- "nvim.multicursor" namespace; the primary cursor is the real one, so with
-- 'follow' off (the default) plain motions like n/N/j/k move only the primary.
--
-- Built-ins kept as-is: Q toggles a cursor, {Visual}Q puts one on each line,
-- zq{motion} places one per motion target (zq* every match), gQ restores the
-- last set, ]C/[C jump between them, q= toggles follow, g<C-a> numbers them,
-- <C-LeftMouse> toggles one. Built-in CTRL-L (clear) is taken by split
-- navigation, so <Esc> clears instead.

local M = {}

local ns = vim.api.nvim_create_namespace "nvim.multicursor"

-- Mappings replay at every cursor during a cascade; these place cursors, so
-- they run once, for the primary only.
local function map(mode, lhs, fn, opts)
  vim.keymap.set(mode, lhs, function()
    if not vim.v.cascading then
      fn()
    end
  end, opts)
end

function M.active(buf)
  return #vim.api.nvim_buf_get_extmarks(buf or 0, ns, 0, -1, { limit = 1 }) > 0
end

function M.clear(buf)
  vim.api.nvim_buf_clear_namespace(buf or 0, ns, 0, -1)
end

-- The pattern the current set of cursors was built from, per buffer, so
-- repeated <C-n> keeps matching a Visual selection instead of switching to
-- the word under the primary.
local function session_pattern()
  return M.active() and vim.b.multicursor_pattern or nil
end

-- Cursor at the primary's position, unless one is already there.
local function add_here()
  local pos = vim.api.nvim_win_get_cursor(0)
  vim.api.nvim_buf_set_extmark(0, ns, pos[1] - 1, pos[2], {})
end

-- The search pattern for the word under the cursor (whole word) or, in
-- Visual mode, the selected text (literal). Leaves Visual mode with the
-- cursor at the start of the selection.
local function pattern()
  local mode = vim.fn.mode()
  if mode == "v" or mode == "V" or mode == "\22" then
    local lines = vim.fn.getregion(vim.fn.getpos "v", vim.fn.getpos ".", { type = mode })
    vim.cmd "normal! \27"
    vim.api.nvim_win_set_cursor(0, { vim.fn.line "'<", vim.fn.col "'<" - 1 })
    local text = table.concat(lines, "\n")
    return "\\V" .. vim.fn.escape(text, "\\"):gsub("\n", "\\n")
  end
  local session = session_pattern()
  if session then
    return session
  end
  local word = vim.fn.expand "<cword>"
  if word == "" then
    return nil
  end
  -- Start of the word, so every cursor sits at the same offset in its match.
  vim.fn.search("\\<", "bcW", vim.fn.line ".")
  return "\\<" .. vim.fn.escape(word, "\\") .. "\\>"
end

-- <C-n>/<C-p>: add a cursor here and move the primary to the next/previous
-- match. The pattern becomes the last search, so n/N then skip a match.
local function add_match(backward)
  return function()
    local pat = pattern()
    if not pat then
      return
    end
    vim.fn.setreg("/", pat)
    vim.b.multicursor_pattern = pat
    vim.v.searchforward = backward and 0 or 1
    add_here()
    if vim.fn.search(pat, backward and "bw" or "w") == 0 then
      vim.notify("multicursor: no more matches", vim.log.levels.INFO)
    end
  end
end

-- <leader>A: a cursor on every match of the word/selection.
local function add_all()
  local pat = pattern()
  if not pat then
    return
  end
  vim.fn.setreg("/", pat)
  vim.b.multicursor_pattern = pat
  local primary = vim.api.nvim_win_get_cursor(0)
  for _, m in ipairs(vim.fn.matchbufline("%", pat, 1, "$")) do
    if not (m.lnum == primary[1] and m.byteidx == primary[2]) then
      vim.api.nvim_buf_set_extmark(0, ns, m.lnum - 1, m.byteidx, {})
    end
  end
end

-- <C-Down>/<C-Up>: add a cursor here and move the primary down/up a line.
local function add_line(dir)
  return function()
    add_here()
    vim.cmd("normal! " .. vim.v.count1 .. (dir > 0 and "j" or "k"))
  end
end

function M.setup()
  map({ "n", "x" }, "<C-n>", add_match(false), { desc = "Multicursor add + next match" })
  map({ "n", "x" }, "<C-p>", add_match(true), { desc = "Multicursor add + prev match" })
  map({ "n", "x" }, "<leader>A", add_all, { desc = "Multicursor on all matches" })
  map("n", "<C-Down>", add_line(1), { desc = "Multicursor add + line down" })
  map("n", "<C-Up>", add_line(-1), { desc = "Multicursor add + line up" })

  -- <Esc>: clear cursors first, search highlight otherwise.
  map("n", "<Esc>", function()
    if M.active() then
      M.clear()
    else
      vim.cmd "nohlsearch"
    end
  end, { desc = "Clear multicursors / search highlights" })
end

return M
