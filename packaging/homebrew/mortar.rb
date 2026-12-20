cask "mortar" do
  version "0.14.0"
  sha256 "@SHA256_DMG@"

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
