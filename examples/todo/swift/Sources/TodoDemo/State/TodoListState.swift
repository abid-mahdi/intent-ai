import Foundation
import Observation

@MainActor
@Observable
public final class TodoListState {
    public var todos: [Todo]
    public var message: String
    private let todoStore: any TodoStore

    public init(todoStore: any TodoStore, todos: [Todo] = [], message: String = "") {
        self.todoStore = todoStore
        self.todos = todos
        self.message = message
    }

    public func add(text: String) async {
        let title: String
        do {
            title = try Title.clean(text: text)
        } catch {
            message = "Enter a title"
            return
        }
        let todo = Todo(title: title, done: false)
        do {
            try await todoStore.save(todo: todo)
        } catch {
            message = "List is full"
            return
        }
        todos.append(todo)
        message = ""
    }
}
