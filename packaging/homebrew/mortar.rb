cask "mortar" do
  version "0.14.0"
  sha256 "d8384465c9b2a6e93ec759bc01374842fb6068014b4c488e937fc70fb931ed79"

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
