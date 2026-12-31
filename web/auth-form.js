for (const form of document.querySelectorAll('form.pia-auth-actions')) {
  let submitted = false;
  form.addEventListener('submit', (event) => {
    if (submitted) {
      event.preventDefault();
      return;
    }
    submitted = true;
    const submitter = event.submitter;
    setTimeout(() => {
      if (submitter && submitter.value === 'approve') {
        submitter.textContent = 'Autorizando…';
      }
      for (const button of form.querySelectorAll('button')) {
        button.disabled = true;
      }
    }, 0);
  });
}
