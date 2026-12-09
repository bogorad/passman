# Release 0.5.6: clear shield colors, badge error fix

Decision (operator): the Dux bar shield uses a clear red and yellow. Green
stays the theme's success color.

Change:
- Dux bar shield: red `#e53935`, yellow `#fdd835`. Before, red and amber
  used the theme's error and warning tints (pink and peach).
- Chrome extension: the three badge calls are awaited, so the badge
  scheduler catches the error when a tab closes before the update. Chrome
  showed it as `Uncaught (in promise) Error: No tab with id`.

Reason: the pink and peach tints did not read as red and yellow in the bar.
The badge error put a false error on the Chrome extension page.
