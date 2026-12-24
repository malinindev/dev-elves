A hook may refuse the push and say what is wrong (a rules check, for example). Fix what it names on
the branch it belongs to, and push again. Some hooks let the same commits through the second time: do
not use that, but for a hook that runs an advisory check, as your rules allow. What you left so, and
what is left after three tries, goes to `remarks`, one line each with why. When GitHub no longer takes
your login (`gh auth status`), return `sign_in`. When the push still does not go through, return
`stuck` with what the hook said.
