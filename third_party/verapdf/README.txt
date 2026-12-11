Place the official Windows veraPDF distribution here before building the app.

Required layout:
  third_party/verapdf/verapdf.exe

Include all files shipped beside verapdf.exe (for example app\ and lib\). The build
copies this directory into the CommonPDF installer and portable archive. veraPDF is
invoked only through CommonPDF's fixed PDF/UA-1 and PDF/UA-2 validation command.
