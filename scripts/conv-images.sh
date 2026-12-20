#!/bin/bash

# Default values
output_arg="webp-output"
resize_width=""
quality=80
declare -a input_files

show_help() {
  echo ""
  echo "Usage: ca-convert-images [-o output_arg] [-r resize_width] [-q quality] [image1 ...]"
  echo "If no image files are provided as arguments, all .png/.jpg/.jpeg in the current directory will be converted"
  echo ""
  echo "Options:"
  echo "  -o <dir>     Output directory (default: $output_arg)"
  echo "  -r <width>   Resize width in pixels (height is auto-scaled)"
  echo "  -q <value>   WebP quality (0-100, default: $quality)"
  echo "  -h           Show this help message"
  echo ""
  echo "Example:"
  echo "  ca-convert-images -o webp -r 800 -q 100"
  exit 0
}

if [[ "$1" == "--help" ]]; then
  show_help
fi

# Parse options
while getopts "o:r:q:h" opt; do
  case $opt in
    o) output_arg="$OPTARG" ;;
    r) resize_width="$OPTARG" ;;
    q) quality="$OPTARG" ;;
    h) show_help ;;
    \?)
      echo "Invalid option: -$OPTARG" >&2
      show_help
      ;;
  esac
done

# shift away parsed options
shift $((OPTIND - 1))
# Remaining arguments are input file paths (if provided)
if [[ $# -gt 0 ]]; then
  input_files=("$@")
else
  # No input files specified, use all matching files in current dir
  shopt -s nullglob
  input_files=( *.png *.jpg *.jpeg )
fi

if [[ ${#input_files[@]} -eq 0 ]]; then
  echo "No input images found."
  exit 1
fi

for img in "${input_files[@]}"; do
  [[ -f "$img" ]] || continue

  base="$(basename "$img")"
  name="${base%.*}"
  out_base="$(basename "$output_arg")"

  # Decide if it's a file path or a directory path
  if [[ "$out_base" == *.* ]]; then
      echo "FILE $out_base"
      # Looks like a file
      mkdir -p "$(dirname "$output_arg")"
      out="$output_arg"
  else
      echo "DIR $out_base"
      # Looks like a directory
      mkdir -p "$output_arg"
      out="$output_arg/$name.webp"
  fi

  echo "Converting: $img -> $out"

  if [[ -n "$resize_width" ]]; then
    cwebp -q "$quality" -resize "$resize_width" 0 "$img" -o "$out"
  else
    cwebp -q "$quality" "$img" -o "$out"
  fi

  if [[ $? -eq 0 ]]; then
    printf "✓ Done\n\n"
  else
    printf "✗ Failed on $img\n\n"
  fi
done
