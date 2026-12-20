cask "mortar" do
  version "0.15.0"
  sha256 "fe5da5c1b3473c9a64b4e60a898a5448bd54fc6b7f58691bb3c8799c5237abf5"

  url "https://github.com/brickbrick-holdings/brickbrick-mortar/releases/download/v#{version}/Mortar-#{version}-macos-universal.dmg"
  name "Mortar"
  name "BrickBrick LLC"
  desc "Local video editor with timeline, captions and review tools"
  homepage "https://mortar.brick-brick.org/"

  app "Mortar.app"

  zap trash: [
    "~/Library/Caches/org.brickbrick.mortar",
    "~/Library/Saved Application State/org.brickbrick.mortar.savedState",
  ]
end
