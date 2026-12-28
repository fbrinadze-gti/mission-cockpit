// Two jobs: the sample rack and the Copy button. Stores nothing, sends nothing.
const NEED = ['None need you.', 'One needs you.', 'Two need you.'];
const NOTE = ['All in line. Nothing is waiting for an answer.', 'One left.', 'A sample rack. The two sticking out are waiting for an answer, so give them one.'];

const rack = document.querySelector('.rack');
if (rack) {
  const strips = [...rack.querySelectorAll('.strip[data-state="asks"]')];
  const reset = rack.querySelector('[data-reset]');
  const acts = new Map(strips.map((s) => [s, s.querySelector('.act').innerHTML]));

  const show = () => {
    const left = strips.filter((s) => s.dataset.state === 'asks').length;
    document.querySelector('[data-need]').textContent = NEED[left];
    rack.querySelector('[role="status"]').textContent = NOTE[left];
    reset.hidden = left === strips.length;
  };

  rack.addEventListener('click', (event) => {
    const button = event.target.closest('.act button');
    if (!button) return;
    const strip = button.closest('.strip');
    const pen = document.createElement('span');
    pen.className = 'pen';
    pen.textContent = button.textContent;
    button.parentElement.replaceChildren(pen);
    strip.dataset.state = 'answered';
    show();
    // The button just pressed is gone, so move focus to the next thing to do.
    (rack.querySelector('.act button') || reset).focus();
  });

  reset.addEventListener('click', () => {
    for (const [strip, html] of acts) {
      strip.querySelector('.act').innerHTML = html;
      strip.dataset.state = 'asks';
    }
    show();
    rack.querySelector('.act button').focus();
  });
}

const copy = document.querySelector('[data-copy]');
if (copy) {
  const command = document.getElementById('command');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(command.textContent);
      copy.textContent = 'Copied';
    } catch {
      // Clipboard refused: select the command so the usual copy keys work.
      getSelection().selectAllChildren(command);
      copy.textContent = 'Selected';
    }
    setTimeout(() => { copy.textContent = 'Copy'; }, 2500);
  });
}
