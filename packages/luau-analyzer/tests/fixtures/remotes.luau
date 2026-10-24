-- Shared remotes container: creates the project's RemoteEvent/RemoteFunction instances.
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Remotes = Instance.new("Folder")
Remotes.Name = "Remotes"
Remotes.Parent = ReplicatedStorage

local ThrowRequest = Instance.new("RemoteEvent")
ThrowRequest.Name = "ThrowRequest"
ThrowRequest.Parent = Remotes

local GetData = Instance.new("RemoteFunction")
GetData.Name = "GetData"
GetData.Parent = Remotes

return Remotes
