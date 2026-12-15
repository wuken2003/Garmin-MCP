# -*- mode: ruby -*-
# Garmin MCP test VM (Rocky Linux 9.4). No plugins / Guest Additions needed:
# project files are uploaded with the file provisioner, node_modules lives only inside the VM.
#
#   vagrant up                                       # first time: setup + sync
#   vagrant provision --provision-with sync          # push host edits into the VM
#   vagrant ssh   ->  dev  |  inspector              # aliases defined by setup

Vagrant.configure("2") do |config|
  config.vm.box = "rockylinux/9"
  config.vm.box_version = "4.0.0" # Rocky-9-Vagrant-Vbox-9.4-20240509.0
  config.vm.box_check_update = false
  config.vm.hostname = "garmin-mcp-test"

  config.vm.synced_folder ".", "/vagrant", disabled: true

  # Same port numbers on host and guest, bound to loopback only.
  { "wrangler dev" => 8788, "inspector ui" => 6274, "inspector proxy" => 6277, "wrangler login" => 8976 }.each do |name, port|
    config.vm.network "forwarded_port", guest: port, host: port, host_ip: "127.0.0.1", id: name
  end

  config.vm.provider "virtualbox" do |vb|
    vb.name = "garmin-mcp-test"
    vb.cpus = 2
    vb.memory = 2048
  end

  # --- one-time setup (root). Deliberately no `dnf update`, to stay on 9.4. ---
  config.vm.provision "setup", type: "shell", privileged: true, inline: <<-'SHELL'
    set -euo pipefail
    dnf install -y curl git gcc-c++ make tar rsync
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    dnf install -y nodejs

    if systemctl is-active --quiet firewalld; then
      for p in 8788 6274 6277 8976; do firewall-cmd --permanent --add-port=${p}/tcp; done
      firewall-cmd --reload
    fi

    cat >> /home/vagrant/.bashrc <<'EOF'

# --- garmin-mcp test VM ---
cd ~/garmin_api 2>/dev/null || true
alias dev='npx wrangler dev --ip 0.0.0.0'
# Inspector 2.x refuses non-loopback binds. Safe here: VM is behind NAT and the host forward is 127.0.0.1-only.
alias inspector='HOST=0.0.0.0 DANGEROUSLY_BIND_ALL_INTERFACES=true npx @modelcontextprotocol/inspector@latest'
EOF
    chown vagrant:vagrant /home/vagrant/.bashrc
    cat /etc/rocky-release; node -v; npm -v
  SHELL

  # --- sync: runs on every `vagrant up` / `vagrant provision` ---
  config.vm.provision "prep", type: "shell", privileged: false, run: "always",
    inline: "rm -rf /tmp/garmin_upload && mkdir -p /tmp/garmin_upload"

  config.vm.provision "upload-src", type: "file", run: "always",
    source: "src/", destination: "/tmp/garmin_upload/src"
  %w[package.json tsconfig.json wrangler.toml].each do |f|
    config.vm.provision "upload-#{f}", type: "file", run: "always",
      source: f, destination: "/tmp/garmin_upload/#{f}"
  end
  if File.exist?(File.join(__dir__, ".dev.vars"))
    config.vm.provision "upload-dev-vars", type: "file", run: "always",
      source: ".dev.vars", destination: "/tmp/garmin_upload/.dev.vars"
  end

  config.vm.provision "sync", type: "shell", privileged: false, run: "always", inline: <<-'SHELL'
    set -uo pipefail
    mkdir -p ~/garmin_api
    need_install=0
    cmp -s /tmp/garmin_upload/package.json ~/garmin_api/package.json || need_install=1
    [ -d ~/garmin_api/node_modules ] || need_install=1
    rsync -a --delete --exclude node_modules --exclude .wrangler \
      --exclude worker-configuration.d.ts /tmp/garmin_upload/ ~/garmin_api/
    [ -f ~/garmin_api/.dev.vars ] && chmod 600 ~/garmin_api/.dev.vars
    cd ~/garmin_api
    if [ "$need_install" = 1 ]; then npm install || exit 1; fi
    echo "== type-check =="
    npm run type-check || echo "!! type-check failed (provision continues)"
    exit 0
  SHELL
end
