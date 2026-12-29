// A session launched under a non-default AlignFirst home passes `ALIGNFIRST_HOME` to the suites and
// scripts it runs. Those that replace `HOME` alone would then use the AlignFirst home of the session.
delete process.env.ALIGNFIRST_HOME;
