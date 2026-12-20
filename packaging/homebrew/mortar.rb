cask "mortar" do
  version "@VERSION@"
  sha256 "@SHA256_DMG@"

  url "https://github.com/brickbrick-holdings/brickbrick-mortar/releases/download/v#{version}/Mortar-#{version}-macos-universal.dmg"
  name "Mortar"
  desc "Local video editor with timeline, captions and review tools"
  homepage "https://mortar.brick-brick.org/"

  app "Mortar.app"
end
