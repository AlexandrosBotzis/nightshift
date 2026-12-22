Build a small kanban board web app with no build step and no runtime dependencies (plain HTML, CSS and ES modules, Node's standard library only).

What it does:
- Three columns: To do, In progress, Done.
- Add a card with a title; new cards go into To do.
- Move a card one column left or right with buttons, and delete a card.
- The board is saved in localStorage and survives a page reload.
- Works well on a phone (390px wide) and on desktop, and is usable with the keyboard.

Structure (the checks rely on these exact names):
- `src/board.js`: an ES module with the board logic only, no DOM access. A board is `{ columns: { todo: Card[], doing: Card[], done: Card[] } }` and a card is `{ id: string, title: string }`. Export:
  - `createBoard()` returns an empty board.
  - `addCard(board, title)` adds a card to `todo`.
  - `moveCard(board, id, direction)` where direction is `"left"` or `"right"`.
  - `deleteCard(board, id)`.
  - `serialize(board)` returns a string, and `deserialize(text)` returns a board.
  - Every function returns a new board and never mutates the one passed in.
- `index.html` and `src/app.js`: the UI, built on `src/board.js`.
- `server.js`: a static file server using `node:http`, listening on the `PORT` environment variable (default 4173).
- `package.json` with `"type": "module"`, `"start": "node server.js"` and a `"test"` script that runs `node --test`.
- Unit tests in `test/` that cover `src/board.js`.
