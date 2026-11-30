document.addEventListener("change", function (event) {
  var control = event.target;
  if (control instanceof HTMLSelectElement && control.form?.hasAttribute("data-record-autosubmit")) {
    control.form.requestSubmit();
  }
});
