{ lib, ... }:

# Hyprland 0.57 reads only Lua config. Each bind renders to
# hl.bind(keys, <dispatcher>, opts) through HM's `_args` settings form.
let
  inline = lib.generators.mkLuaInline;
  toLua = lib.generators.toLua { };

  bind = keys: dispatcher: {
    _args = [
      keys
      (inline dispatcher)
    ];
  };

  exec = keys: cmd: bind keys "hl.dsp.exec_cmd(${toLua cmd})";

  directions = {
    h = "left";
    j = "down";
    k = "up";
    l = "right";
  };

  workspaces = map toString (lib.range 1 9);
in
{
  inherit bind exec;

  binds =
    lib.mapAttrsToList (
      key: dir: bind "SUPER + ${key}" ''hl.dsp.focus({ direction = "${dir}" })''
    ) directions
    ++ lib.mapAttrsToList (
      key: dir: bind "SUPER + SHIFT + ${key}" ''hl.dsp.window.swap({ direction = "${dir}" })''
    ) directions
    ++ map (ws: bind "SUPER + ${ws}" "hl.dsp.focus({ workspace = ${ws} })") workspaces
    ++ map (ws: bind "SUPER + SHIFT + ${ws}" "hl.dsp.window.move({ workspace = ${ws} })") workspaces
    ++ [
      (bind "SUPER + W" "hl.dsp.window.close()")
      (bind "SUPER + F" ''hl.dsp.window.fullscreen({ mode = "maximized", action = "toggle" })'')
      (bind "SUPER + G" ''hl.dsp.window.float({ action = "toggle" })'')

      (bind "SUPER + O" ''hl.dsp.layout("togglesplit")'')
      # Cycle dwindle <-> master. `hyprctl keyword` is gone in Lua mode, so
      # this sets the option from Lua instead of a shell helper.
      (bind "SUPER + SHIFT + O" ''
        function()
          local next = hl.get_config("general.layout") == "dwindle" and "master" or "dwindle"
          hl.config({ general = { layout = next } })
        end'')

      (exec "Print" "hyprshot -m region --freeze")

      (exec "SUPER + Return" "wezterm")
      (exec "ALT + Space" "vicinae toggle")

      (exec "SUPER + Escape" "noctalia msg session lock")

      # Hyprspace registers hl.plugin.overview.* only once loaded; the
      # functions act immediately, so the bind wraps them in a function.
      # release = true: fire on a bare Super tap only, not when Super is held
      # as the modifier for another bind (e.g. SUPER + 1).
      {
        _args = [
          "SUPER + Super_L"
          (inline ''
            function()
              if hl.plugin.overview then hl.plugin.overview.toggle() end
            end'')
          { release = true; }
        ];
      }

      (exec "SUPER + Space" "noctalia msg panel-toggle launcher")
    ];
}
