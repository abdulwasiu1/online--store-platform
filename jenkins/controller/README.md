# Jenkins controller image example

This image is a learning baseline for reproducible plugin installation. Before production use, replace the controller tag with the currently supported LTS version, pin every plugin and dependency to a tested version, scan the image, and test backup/restore and upgrade procedures.

Build from this directory:

```powershell
docker build --tag online-store-jenkins-controller:lab .
```

Do not run application builds on the controller. Set built-in executors to zero and attach isolated agents.
