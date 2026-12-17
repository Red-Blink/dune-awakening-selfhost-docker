#!/usr/bin/env bash
# Source this helper with a file argument. Parse one assignment per line.
# Do not execute stored settings or print their contents on parse errors.
dune_read_settings() {
  local _ds_line _ds_key _ds_value _ds_char _ds_out _ds_quote _ds_next _ds_flags
  local _ds_i _ds_n=0
  local _ds_assignment='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$'
  while IFS= read -r _ds_line || [[ -n $_ds_line ]]; do
    ((_ds_n+=1))
    _ds_line=${_ds_line%$'\r'}
    [[ $_ds_line =~ ^[[:space:]]*(#|$) ]] && continue
    if ! [[ $_ds_line =~ $_ds_assignment ]]; then
      printf 'Invalid setting in %s at line %d. Use one KEY=value per line.\n' "$1" "$_ds_n" >&2
      return 1
    fi
    _ds_key=${BASH_REMATCH[2]}
    _ds_value=${BASH_REMATCH[3]}
    case "$_ds_key" in
      _ds_*|BASH*|SHELLOPTS|ENV|PATH|CDPATH|IFS|PROMPT_COMMAND|PS[0-9]|LD_*|PYTHONPATH|NODE_OPTIONS|GLOBIGNORE|RANDOM|SECONDS|LINENO|OPTIND|HISTFILE|SHELL|HOME)
        printf 'Reserved variable in %s at line %d\n' "$1" "$_ds_n" >&2
        return 1 ;;
    esac
    # Never assign through integer, array, or reference attributes.
    _ds_flags=''
    if [[ -v $_ds_key ]]; then _ds_flags=${!_ds_key@a}; fi
    case "$_ds_flags" in *[ianAr]*) return 1 ;; esac
    _ds_quote=${_ds_value:0:1}
    if [[ $_ds_quote == '"' || $_ds_quote == "'" ]]; then
      _ds_out=''
      for ((_ds_i=1; _ds_i<${#_ds_value}; _ds_i++)); do
        _ds_char=${_ds_value:_ds_i:1}
        if [[ $_ds_char == "$_ds_quote" ]]; then
          [[ ${_ds_value:_ds_i+1} =~ ^[[:space:]]*(#.*)?$ ]] || return 1
          break
        fi
        if [[ $_ds_char == '\' && $_ds_quote == '"' ]]; then
          _ds_next=${_ds_value:_ds_i+1:1}
          case "$_ds_next" in '\'|'"'|'$'|'`') _ds_char=$_ds_next; ((_ds_i+=1)) ;; esac
        fi
        _ds_out+=$_ds_char
      done
      (( _ds_i < ${#_ds_value} )) || return 1
      _ds_value=$_ds_out
    else
      _ds_value=${_ds_value%%[[:blank:]]#*}
      _ds_value=${_ds_value//\\ / }
    fi
    if [[ -n ${2:-} ]]; then
      if [[ $_ds_key == "$2" ]]; then printf '%s' "$_ds_value"; return 0; fi
      continue
    fi
    printf -v "$_ds_key" '%s' "$_ds_value" || return 1
  done < "$1"
}

dune_read_settings "$1" "${2:-}" || { printf 'Failed to read settings from %s. Check the file format.\n' "$1" >&2; exit 1; }
