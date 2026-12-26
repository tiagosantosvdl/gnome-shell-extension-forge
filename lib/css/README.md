# CSS module in Forge

Parse CSS into a syntax tree and stringify it when updating the extension's `stylesheet.css`.
The example below is relative to a module in `lib/css/`.

## CSS Parser from ReworkCSS
Credits: https://github.com/reworkcss/css
Modified to work in GNOME-Shell by Forge

### Usage

```js
import { parse, stringify } from "./index.js";

const ast = parse("body { font-size: 12px; }");
const css = stringify(ast);
console.log(css);

```

### Example

CSS:

```css
body {
  background: #eee;
  color: #888;
}
```

Parse tree:

```json
{
  "type": "stylesheet",
  "stylesheet": {
    "rules": [
      {
        "type": "rule",
        "selectors": [
          "body"
        ],
        "declarations": [
          {
            "type": "declaration",
            "property": "background",
            "value": "#eee",
            "position": {
              "start": {
                "line": 2,
                "column": 3
              },
              "end": {
                "line": 2,
                "column": 19
              }
            }
          },
          {
            "type": "declaration",
            "property": "color",
            "value": "#888",
            "position": {
              "start": {
                "line": 3,
                "column": 3
              },
              "end": {
                "line": 3,
                "column": 14
              }
            }
          }
        ],
        "position": {
          "start": {
            "line": 1,
            "column": 1
          },
          "end": {
            "line": 4,
            "column": 2
          }
        }
      }
    ]
  }
}
```
